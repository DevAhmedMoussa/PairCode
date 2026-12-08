import { parentPort, workerData } from "node:worker_threads";
import * as Y from "yjs";
import { signSyncToken } from "@paircode/protocol";
import { SimClient } from "./client.js";
import { Histogram } from "./histogram.js";
import type { RoomSpec } from "./seed.js";

/**
 * One worker thread drives a share of the rooms. All clients of a room live in the same
 * worker, so the sender's timestamp and the receivers' arrival times come from one clock.
 *
 * End-to-end latency = from the sender's `text.insert` to the moment a *different* client
 * has applied that character (the same "remote keystroke" the spec budgets at 100 ms p95),
 * minus only rendering, which has no equivalent here.
 */
export type WorkerInput = {
  rooms: RoomSpec[];
  urls: string[];
  secret: string;
  charsPerSecond: number;
  connectPerSecond: number;
};

export type ToWorker = { type: "start" } | { type: "measure"; on: boolean } | { type: "stop" };

export type RoomResult = {
  docName: string;
  converged: boolean;
  text: string;
  /** Every character every client typed is in the final text. */
  noEditsLost: boolean;
  /** Per client: typed, and how many of its letters the final text holds (on failure). */
  mismatches: Array<{ letter: string; typed: number; inText: number; inOwnDoc: number }>;
};

export type FromWorker =
  | { type: "connected" }
  | {
      type: "result";
      histogram: Uint32Array;
      typed: number;
      skipped: number;
      samples: number;
      reconnectMs: number[];
      stillDisconnected: number;
      rooms: RoomResult[];
    };

const input = workerData as WorkerInput;
const port = parentPort!;

type Pending = { at: number; remaining: number };
const sentAt = new Map<string, Pending>();
const histogram = new Histogram();
let measuring = false;
let samples = 0;
let skipped = 0;

const rooms = input.rooms.map((spec) => {
  const clients = spec.users.map((user, j) => {
    const token = () =>
      signSyncToken(
        {
          sub: user.id,
          pid: spec.projectId,
          user: { id: user.id, name: user.name, avatarUrl: "", color: "#64748b" },
        },
        input.secret,
        60 * 60,
      );
    // Spread each room's clients over all instances, so most updates cross Redis.
    return new SimClient(
      input.urls,
      j + spec.index,
      spec.docName,
      token,
      String.fromCharCode(97 + j),
    );
  });
  for (const client of clients) {
    client.doc.on("afterTransaction", (tr: Y.Transaction) => {
      if (tr.origin !== client) return; // only arrivals from the server
      const now = performance.now();
      for (const [id, after] of tr.afterState) {
        const before = tr.beforeState.get(id) ?? 0;
        for (let clock = before; clock < after; clock++) {
          const key = `${id}:${clock}`;
          const pending = sentAt.get(key);
          if (!pending) continue;
          if (measuring) {
            histogram.record(now - pending.at);
            samples += 1;
          }
          pending.remaining -= 1;
          if (pending.remaining <= 0) sentAt.delete(key);
        }
      }
    });
  }
  return { spec, clients };
});
const allClients = rooms.flatMap((r) => r.clients);
/** How many other clients must receive each client's keystrokes. */
const receivers = rooms.flatMap((r) => r.clients.map(() => r.clients.length - 1));

async function connectAll(): Promise<void> {
  const gapMs = 1000 / input.connectPerSecond;
  for (const client of allClients) {
    void client.connect();
    await new Promise((r) => setTimeout(r, gapMs));
  }
  while (!allClients.every((c) => c.synced)) await new Promise((r) => setTimeout(r, 50));
}

// Typing: each client types `charsPerSecond`, at a random phase so keystrokes don't align.
let typingTimer: NodeJS.Timeout | null = null;
function startTyping(): void {
  const interval = 1000 / input.charsPerSecond;
  const next = allClients.map(() => performance.now() + Math.random() * interval);
  typingTimer = setInterval(() => {
    const now = performance.now();
    for (const [i, client] of allClients.entries()) {
      if (next[i]! > now) continue;
      // A person doesn't type faster to make up for a slow machine: if this thread fell
      // behind, skip the missed keystrokes rather than sending them in a burst.
      next[i]! += interval;
      if (next[i]! <= now) {
        skipped += Math.ceil((now - next[i]!) / interval);
        next[i] = now + interval;
      }
      const at = performance.now(); // before the insert, which sends synchronously
      const id = client.type();
      sentAt.set(`${id.client}:${id.clock}`, { at, remaining: receivers[i]! });
    }
    // Forget keystrokes nobody received within 60 s (their receiver was away for good).
    if (sentAt.size > 500_000) {
      for (const [key, pending] of sentAt) if (now - pending.at > 60_000) sentAt.delete(key);
    }
  }, 5);
}

async function stop(): Promise<void> {
  if (typingTimer) clearInterval(typingTimer);
  measuring = false;
  // Converged = every client in the room has the same state vector (and therefore text).
  const deadline = Date.now() + 30_000;
  const sameState = (clients: SimClient[]) => {
    const first = Y.encodeStateVector(clients[0]!.doc).toString();
    return clients.every((c) => c.synced && Y.encodeStateVector(c.doc).toString() === first);
  };
  while (Date.now() < deadline && !rooms.every((r) => sameState(r.clients))) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const results: RoomResult[] = rooms.map(({ spec, clients }) => {
    const text = clients[0]!.text.toString();
    const converged = clients.every((c) => c.text.toString() === text);
    const count = (t: string, letter: string) => t.split(letter).length - 1;
    const mismatches = clients
      .map((c) => ({
        letter: c.letter,
        typed: c.typed,
        inText: count(text, c.letter),
        inOwnDoc: count(c.text.toString(), c.letter),
      }))
      .filter((m) => m.inText !== m.typed);
    return {
      docName: spec.docName,
      converged,
      text,
      noEditsLost: mismatches.length === 0,
      mismatches,
    };
  });
  const message: FromWorker = {
    type: "result",
    histogram: histogram.counts,
    typed: allClients.reduce((n, c) => n + c.typed, 0),
    skipped,
    samples,
    reconnectMs: allClients.flatMap((c) => c.reconnectMs),
    stillDisconnected: allClients.filter((c) => c.disconnected).length,
    rooms: results,
  };
  port.postMessage(message);
  for (const client of allClients) client.close();
}

port.on("message", (message: ToWorker) => {
  if (message.type === "start") startTyping();
  else if (message.type === "measure") measuring = message.on;
  else if (message.type === "stop") void stop();
});

await connectAll();
port.postMessage({ type: "connected" } satisfies FromWorker);
