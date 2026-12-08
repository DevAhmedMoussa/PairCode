import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import type WebSocket from "ws";
import { CLOSE_CODES, MessageType, SyncStep } from "@paircode/protocol";
import { DocSize, TokenBucket, backpressure } from "../src/limits.js";
import { rawSocket, startTestEnv, type TestEnv } from "./helpers.js";

function updateMessage(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MessageType.sync);
  encoding.writeVarUint(encoder, SyncStep.update);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

/** Resolves once the server has joined the socket to its room (its step 1 arrives). */
function joined(ws: WebSocket): Promise<void> {
  return new Promise((resolve) => ws.once("message", () => resolve()));
}

describe("limit building blocks", () => {
  it("token bucket: a burst of `rate`, then `rate` per second", () => {
    let now = 0;
    const bucket = new TokenBucket(50, () => now);
    for (let i = 0; i < 50; i++) expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
    now += 100; // 0.1 s refills 5
    for (let i = 0; i < 5; i++) expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
    now += 10_000; // never more than one second's worth
    for (let i = 0; i < 50; i++) expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });

  it("backpressure: drop awareness above 1 MB, close above 8 MB, never drop updates", () => {
    const MB = 1024 * 1024;
    expect(backpressure(0, true)).toBe("send");
    expect(backpressure(2 * MB, true)).toBe("drop");
    expect(backpressure(2 * MB, false)).toBe("send");
    expect(backpressure(9 * MB, false)).toBe("close");
    expect(backpressure(9 * MB, true)).toBe("close");
  });

  it("document size: the estimate only re-measures near the limit and never under-counts", () => {
    const doc = new Y.Doc();
    const text = doc.getText("content");
    const size = new DocSize(doc, 1000);
    text.insert(0, "x".repeat(600));
    size.grow(Y.encodeStateAsUpdate(doc).length);
    expect(size.estimate).toBeGreaterThanOrEqual(Y.encodeStateAsUpdate(doc).length);
    expect(size.allows(300)).toBe(true); // re-measured: ~600 bytes really
    text.delete(0, 600); // deletes leave tombstones but shrink the encoding
    expect(size.allows(900)).toBe(true);
    expect(size.allows(5000)).toBe(false);
  });
});

describe("limits over the wire", () => {
  let env: TestEnv;
  afterEach(() => env?.close());

  it("closes a connection sending more than 50 updates per second with 4008", async () => {
    env = await startTestEnv();
    const room = env.room();
    const { ws, closed } = rawSocket(env.server.port, `${room}?token=${await env.token("ana")}`);
    await joined(ws);
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on("update", (u: Uint8Array) => updates.push(u));
    for (let i = 0; i < 80; i++) doc.getText("content").insert(i, "a");
    for (const u of updates) ws.send(updateMessage(u));
    expect(await closed).toBe(CLOSE_CODES.rateLimited);
    // The first 50 (plus whatever refilled while they arrived) were applied; the rest weren't.
    const applied = env.server.rooms.get(room)!.doc.getText("content").length;
    expect(applied).toBeGreaterThanOrEqual(50);
    expect(applied).toBeLessThan(80);
  });

  it("refuses an edit that would grow a document past its size limit, with 4009", async () => {
    env = await startTestEnv({ roomLimits: { maxDocumentBytes: 1000 } });
    const room = env.room();
    const { ws, closed } = rawSocket(env.server.port, `${room}?token=${await env.token("ana")}`);
    await joined(ws);
    const doc = new Y.Doc();
    doc.getText("content").insert(0, "small");
    ws.send(updateMessage(Y.encodeStateAsUpdate(doc)));
    const big = new Y.Doc();
    big.getText("content").insert(0, "x".repeat(2000));
    ws.send(updateMessage(Y.encodeStateAsUpdate(big)));
    expect(await closed).toBe(CLOSE_CODES.tooLarge);
    expect(env.server.rooms.get(room)!.doc.getText("content").toString()).toBe("small");
  });

  it("admits at most maxEditors distinct editors; viewers and second tabs still get in", async () => {
    env = await startTestEnv({ roomLimits: { maxEditors: 2 } });
    const room = env.room();
    const open = async (user: string, role: "EDITOR" | "VIEWER" = "EDITOR") => {
      const socket = rawSocket(env.server.port, `${room}?token=${await env.token(user, role)}`);
      let code: number | null = null;
      void socket.closed.then((c) => (code = c));
      const first = await Promise.race([joined(socket.ws).then(() => "joined"), socket.closed]);
      return { ...socket, first, code: () => code };
    };
    const ana = await open("ana");
    const omar = await open("omar");
    expect([ana.first, omar.first]).toEqual(["joined", "joined"]);

    const vera = await open("vera");
    expect(vera.first).toBe(CLOSE_CODES.roomFull);

    const anaTab2 = await open("ana");
    const viewer = await open("vic", "VIEWER");
    expect([anaTab2.first, viewer.first]).toEqual(["joined", "joined"]);

    // When an editor leaves, there's room again.
    omar.ws.close();
    await omar.closed;
    await new Promise((r) => setTimeout(r, 20));
    const vera2 = await open("vera");
    expect(vera2.first).toBe("joined");
    for (const s of [ana, anaTab2, viewer, vera2]) s.ws.close();
  });
});
