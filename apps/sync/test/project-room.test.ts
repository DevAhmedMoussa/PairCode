import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import {
  CLOSE_CODES,
  FILES_MAP,
  LIMITS,
  MessageType,
  SyncStep,
  parseServerBroadcast,
  type FileEntry,
} from "@paircode/protocol";
import { BROADCAST_INTERVAL_MS, REFRESH_PER_SECOND } from "../src/rooms.js";
import { projectUpdateError } from "../src/project-guard.js";
import { rawSocket, startTestEnv, type TestEnv, waitFor, waitForSynced } from "./helpers.js";

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

const entry = (path: string, isDir = false): FileEntry => ({
  path,
  isDir,
  createdBy: "u1",
  createdAt: 1,
});

/** An update produced by a client that writes `mutate` into a copy of `base`. */
function updateFrom(base: Y.Doc, mutate: (doc: Y.Doc) => void): Uint8Array {
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(base));
  const sv = Y.encodeStateVector(client);
  mutate(client);
  return Y.encodeStateAsUpdate(client, sv);
}

describe("projectUpdateError (file-tree guard)", () => {
  it("accepts creating, renaming and deleting well-formed entries", () => {
    const doc = new Y.Doc();
    const create = updateFrom(doc, (d) => d.getMap(FILES_MAP).set("f1", entry("src/a.ts")));
    expect(projectUpdateError(doc, create)).toBeNull();
    Y.applyUpdate(doc, create);
    const rename = updateFrom(doc, (d) => d.getMap(FILES_MAP).set("f1", entry("src/b.ts")));
    expect(projectUpdateError(doc, rename)).toBeNull();
    const remove = updateFrom(doc, (d) => d.getMap(FILES_MAP).delete("f1"));
    expect(projectUpdateError(doc, remove)).toBeNull();
  });

  it("refuses traversal paths, malformed entries, bad ids and other root types", () => {
    const doc = new Y.Doc();
    const bad = [
      updateFrom(doc, (d) => d.getMap(FILES_MAP).set("f1", entry("../etc/passwd"))),
      updateFrom(doc, (d) => d.getMap(FILES_MAP).set("f1", entry("/abs"))),
      updateFrom(doc, (d) => d.getMap(FILES_MAP).set("f1", { path: "a.ts" })),
      updateFrom(doc, (d) => d.getMap(FILES_MAP).set("f1", new Y.Map())),
      updateFrom(doc, (d) => d.getMap(FILES_MAP).set("bad id!", entry("a.ts"))),
      updateFrom(doc, (d) => d.getText("sneaky").insert(0, "x")),
    ];
    for (const update of bad) expect(projectUpdateError(doc, update)).not.toBeNull();
    expect(doc.getMap(FILES_MAP).size).toBe(0); // never touched
  });

  it("enforces the file limit", () => {
    const doc = new Y.Doc();
    const tooMany = updateFrom(doc, (d) => {
      const files = d.getMap(FILES_MAP);
      for (let i = 0; i <= LIMITS.maxFilesPerProject; i++) files.set(`f${i}`, entry(`f${i}.ts`));
    });
    expect(projectUpdateError(doc, tooMany)).toMatch(/more than/);
  });
});

function syncUpdateMessage(update: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MessageType.sync);
  encoding.writeVarUint(enc, SyncStep.update);
  encoding.writeVarUint8Array(enc, update);
  return encoding.toUint8Array(enc);
}

function broadcastMessage(json: string): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MessageType.broadcast);
  encoding.writeVarString(enc, json);
  return encoding.toUint8Array(enc);
}

describe("project rooms over the wire", () => {
  it("syncs valid tree edits and closes a client that sends an invalid one", async () => {
    env = await startTestEnv();
    const room = env.room("project");
    const a = env.client(room, await env.token("a"));
    const b = env.client(room, await env.token("b"));
    await Promise.all([waitForSynced(a), waitForSynced(b)]);
    a.doc.getMap(FILES_MAP).set("f1", entry("src/main.ts"));
    await waitFor(() => b.doc.getMap(FILES_MAP).has("f1"));

    const { ws, closed } = rawSocket(env.server.port, `${room}?token=${await env.token("evil")}`);
    await new Promise((r) => ws.once("open", r));
    const server = env.server.rooms.get(room)!.doc;
    ws.send(
      syncUpdateMessage(updateFrom(server, (d) => d.getMap(FILES_MAP).set("f2", entry("../x")))),
    );
    expect(await closed).toBe(CLOSE_CODES.badRequest);
    expect(server.getMap(FILES_MAP).has("f2")).toBe(false);
    expect(b.doc.getMap(FILES_MAP).has("f2")).toBe(false);
  });

  it("relays 'bring everyone here' with the sender's identity stamped by the server", async () => {
    env = await startTestEnv();
    const room = env.room("project");
    const listener = rawSocket(env.server.port, `${room}?token=${await env.token("omar")}`);
    const received: string[] = [];
    listener.ws.on("message", (data: Buffer) => {
      const dec = decoding.createDecoder(new Uint8Array(data));
      if (decoding.readVarUint(dec) === MessageType.broadcast) {
        received.push(decoding.readVarString(dec));
      }
    });
    const sender = rawSocket(env.server.port, `${room}?token=${await env.token("ana")}`);
    await Promise.all([
      new Promise((r) => listener.ws.once("open", r)),
      new Promise((r) => sender.ws.once("open", r)),
    ]);
    // Joining reads the role from Postgres: wait until both are really in the room.
    await waitFor(() => env!.server.rooms.get(room)?.size === 2);

    // A forged "from" is ignored; a second summon within the interval is dropped.
    sender.ws.send(broadcastMessage('{"kind":"summon","from":{"id":"omar","name":"Omar"}}'));
    sender.ws.send(broadcastMessage('{"kind":"summon"}'));
    await waitFor(() => received.length >= 1);
    await new Promise((r) => setTimeout(r, Math.min(200, BROADCAST_INTERVAL_MS)));
    expect(received).toHaveLength(1);
    const msg = parseServerBroadcast(received[0]!);
    expect(msg?.from.id).toBe("ana");
    expect(msg?.from.name).toBe("User ana");

    sender.ws.send(broadcastMessage('{"kind":"nope"}'));
    expect(await sender.closed).toBe(CLOSE_CODES.badRequest);
    listener.ws.close();
  });

  it("relays comment/chat refresh notices, rate limited per connection", async () => {
    env = await startTestEnv();
    const room = env.room("project");
    const listener = rawSocket(env.server.port, `${room}?token=${await env.token("omar")}`);
    const received: string[] = [];
    listener.ws.on("message", (data: Buffer) => {
      const dec = decoding.createDecoder(new Uint8Array(data));
      if (decoding.readVarUint(dec) === MessageType.broadcast) {
        received.push(decoding.readVarString(dec));
      }
    });
    const sender = rawSocket(env.server.port, `${room}?token=${await env.token("ana")}`);
    await Promise.all([
      new Promise((r) => listener.ws.once("open", r)),
      new Promise((r) => sender.ws.once("open", r)),
    ]);
    // Joining reads the role from Postgres: wait until both are really in the room.
    await waitFor(() => env!.server.rooms.get(room)?.size === 2);

    for (let i = 0; i < 20; i++) {
      sender.ws.send(broadcastMessage('{"kind":"refresh","topic":"comments","fileId":"f1"}'));
    }
    await waitFor(() => received.length >= REFRESH_PER_SECOND);
    await new Promise((r) => setTimeout(r, 100));
    // A burst gets through up to the bucket size (plus at most one refill), not all 20.
    expect(received.length).toBeGreaterThanOrEqual(REFRESH_PER_SECOND);
    expect(received.length).toBeLessThanOrEqual(REFRESH_PER_SECOND + 1);
    const msg = parseServerBroadcast(received[0]!);
    expect(msg).toMatchObject({ kind: "refresh", topic: "comments", fileId: "f1" });
    expect(msg?.from.id).toBe("ana");
    listener.ws.close();
    sender.ws.close();
  });
});
