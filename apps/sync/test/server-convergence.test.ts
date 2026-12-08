import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { MemoryAccessStore } from "../src/auth.js";
import { MemoryHub, MemoryLocks } from "../src/bus.js";
import { MemoryDocStore } from "../src/persistence.js";
import { startTestEnv, type TestEnv, waitFor, waitForSynced } from "./helpers.js";

/**
 * Same convergence property, but end to end: 3 real y-websocket clients type concurrently
 * through the real server over real sockets. Fewer runs, because each one uses the network.
 */
let env: TestEnv;
let tokens: string[];
beforeAll(async () => {
  env = await startTestEnv();
  tokens = [await env.token("a"), await env.token("b"), await env.token("c")];
});
afterAll(async () => {
  await env.close();
});

type Op = { client: number; at: number; insert: string; del: number };
const opArb = fc.record({
  client: fc.integer({ min: 0, max: 2 }),
  at: fc.double({ min: 0, max: 1, noNaN: true }),
  insert: fc.string({ maxLength: 4 }),
  del: fc.integer({ min: 0, max: 3 }),
});

describe("convergence through the sync server", () => {
  it("3 clients editing concurrently end with identical text", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops: Op[]) => {
        const room = env.room();
        const clients = tokens.map((t) => env.client(room, t));
        try {
          await Promise.all(clients.map(waitForSynced));
          // Fire all edits without waiting for the network, so they really are concurrent.
          for (const op of ops) {
            const text = clients[op.client]!.text;
            const at = Math.floor(op.at * text.length);
            if (op.del > 0 && at < text.length) text.delete(at, Math.min(op.del, text.length - at));
            if (op.insert) text.insert(at, op.insert);
          }
          const read = () => clients.map((c) => c.text.toString());
          await waitFor(() => new Set(read()).size === 1, { timeoutMs: 5000 });
          // The server's own replica must agree as well.
          expect(env.server.rooms.get(room)!.doc.getText("content").toString()).toBe(read()[0]);
        } finally {
          clients.forEach((c) => c.destroy());
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe("convergence across instances (Redis bridge)", () => {
  let a: TestEnv;
  let b: TestEnv;
  let tokens3: string[];
  beforeAll(async () => {
    const hub = new MemoryHub();
    const access = new MemoryAccessStore();
    const store = new MemoryDocStore();
    const locks = new MemoryLocks();
    a = await startTestEnv({ access, store, locks, bus: hub.bus(), instanceId: "a" });
    b = await startTestEnv({ access, store, locks, bus: hub.bus(), instanceId: "b" });
    tokens3 = [await a.token("a"), await a.token("b"), await a.token("c")];
  });
  afterAll(async () => {
    await Promise.all([a.close(), b.close()]);
  });

  it("3 clients split over 2 instances end with identical text, as do both servers", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops: Op[]) => {
        const room = a.room();
        const clients = tokens3.map((t, i) => (i === 1 ? b : a).client(room, t));
        try {
          await Promise.all(clients.map(waitForSynced));
          for (const op of ops) {
            const text = clients[op.client]!.text;
            const at = Math.floor(op.at * text.length);
            if (op.del > 0 && at < text.length) text.delete(at, Math.min(op.del, text.length - at));
            if (op.insert) text.insert(at, op.insert);
          }
          const read = () => [
            ...clients.map((c) => c.text.toString()),
            a.server.rooms.get(room)?.doc.getText("content").toString(),
            b.server.rooms.get(room)?.doc.getText("content").toString(),
          ];
          await waitFor(() => new Set(read()).size === 1, { timeoutMs: 5000 });
        } finally {
          clients.forEach((c) => c.destroy());
        }
      }),
      { numRuns: 25 },
    );
  });
});
