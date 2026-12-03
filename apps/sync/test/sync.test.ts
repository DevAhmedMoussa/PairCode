import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import { CLOSE_CODES, MessageType } from "@paircode/protocol";
import { roomNameFromUrl } from "../src/connection.js";
import { Room, type Peer } from "../src/rooms.js";
import { startSyncServer, type SyncServer } from "../src/server.js";
import { connectClient, type TestClient, uniqueRoom, waitFor, waitForSynced } from "./helpers.js";

let server: SyncServer | undefined;
const clients: TestClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.destroy();
  await server?.close();
  server = undefined;
});

async function start(opts: { heartbeatIntervalMs?: number; roomIdleMs?: number } = {}) {
  server = await startSyncServer({ port: 0, host: "127.0.0.1", instanceId: "t", ...opts });
  return server;
}

function client(room: string, connect = true): TestClient {
  const c = connectClient(server!.port, room, connect);
  clients.push(c);
  return c;
}

function closeCode(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once("close", (code) => resolve(code)));
}

describe("sync handshake", () => {
  it("sends existing content to a late joiner", async () => {
    await start();
    const room = uniqueRoom();
    const a = client(room);
    await waitForSynced(a);
    a.text.insert(0, "hello world");

    const b = client(room);
    await waitForSynced(b);
    await waitFor(() => b.text.toString() === "hello world");
  });

  it("relays live edits between clients", async () => {
    await start();
    const room = uniqueRoom();
    const a = client(room);
    const b = client(room);
    await Promise.all([waitForSynced(a), waitForSynced(b)]);

    a.text.insert(0, "abc");
    await waitFor(() => b.text.toString() === "abc");
    b.text.insert(3, "def");
    await waitFor(() => a.text.toString() === "abcdef");
  });

  it("merges edits made while a client was disconnected (step 2 in both directions)", async () => {
    await start();
    const room = uniqueRoom();
    const a = client(room);
    const b = client(room);
    await Promise.all([waitForSynced(a), waitForSynced(b)]);
    a.text.insert(0, "shared ");
    await waitFor(() => b.text.toString() === "shared ");

    a.provider.disconnect();
    a.text.insert(a.text.length, "offline-A");
    b.text.insert(0, "online-B ");

    a.provider.connect();
    await waitForSynced(a);
    await waitFor(() => a.text.toString() === b.text.toString());
    expect(a.text.toString()).toContain("offline-A");
    expect(a.text.toString()).toContain("online-B ");
  });

  it("keeps the room in memory while empty, then unloads it after the idle timeout", async () => {
    const s = await start({ roomIdleMs: 100 });
    const room = uniqueRoom();
    const a = client(room);
    await waitForSynced(a);
    a.text.insert(0, "kept");
    a.destroy();

    await waitFor(() => s.rooms.get(room)?.size === 0);
    const b = client(room);
    await waitForSynced(b);
    await waitFor(() => b.text.toString() === "kept");
    b.destroy();

    await waitFor(() => s.rooms.get(room) === undefined, { timeoutMs: 2000 });
  });
});

describe("awareness", () => {
  it("shares presence and removes it when the socket closes", async () => {
    await start();
    const room = uniqueRoom();
    const a = client(room);
    const b = client(room);
    await Promise.all([waitForSynced(a), waitForSynced(b)]);

    a.provider.awareness.setLocalStateField("user", { name: "Ana" });
    const aId = a.doc.clientID;
    await waitFor(() => b.provider.awareness.getStates().has(aId));
    expect(b.provider.awareness.getStates().get(aId)).toMatchObject({ user: { name: "Ana" } });

    // Simulate a crash: no goodbye message from the client, the server must clean up.
    (a.provider.ws as unknown as WebSocket).terminate();
    a.provider.shouldConnect = false;
    await waitFor(() => !b.provider.awareness.getStates().has(aId), { timeoutMs: 2000 });
  });

  it("tells a new joiner who is already present", async () => {
    await start();
    const room = uniqueRoom();
    const a = client(room);
    await waitForSynced(a);
    a.provider.awareness.setLocalStateField("user", { name: "Ana" });
    await waitFor(() => server!.rooms.get(room)!.awareness.getStates().has(a.doc.clientID));

    const b = client(room);
    await waitFor(() => b.provider.awareness.getStates().has(a.doc.clientID));
  });
});

describe("room logic", () => {
  it("does not echo a document update back to its author", () => {
    const room = new Room("file:unit");
    const sentTo = { a: [] as Uint8Array[], b: [] as Uint8Array[] };
    const a: Peer = { send: (m) => sentTo.a.push(m) };
    const b: Peer = { send: (m) => sentTo.b.push(m) };
    room.join(a);
    room.join(b);
    sentTo.a.length = 0;
    sentTo.b.length = 0;

    const author = new Y.Doc();
    author.getText("content").insert(0, "x");
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.sync);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(author));
    room.handleMessage(a, encoding.toUint8Array(encoder));

    expect(room.doc.getText("content").toString()).toBe("x");
    expect(sentTo.a).toHaveLength(0);
    expect(sentTo.b).toHaveLength(1);
    room.destroy();
  });

  it("parses room names from the URL path", () => {
    expect(roomNameFromUrl("/file:demo")).toBe("file:demo");
    expect(roomNameFromUrl("/project:abc?token=x")).toBe("project:abc");
    expect(roomNameFromUrl("/file%3Ademo")).toBe("file:demo");
    expect(roomNameFromUrl("/")).toBeNull();
    expect(roomNameFromUrl("/file:../etc")).toBeNull();
    expect(roomNameFromUrl("/%E0%A4%A")).toBeNull();
  });
});

describe("rejecting bad input", () => {
  it("closes connections to an invalid room", async () => {
    const s = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/not-a-room`);
    expect(await closeCode(ws)).toBe(CLOSE_CODES.badRequest);
  });

  it("closes connections that send malformed binary messages", async () => {
    const s = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/${uniqueRoom()}`);
    ws.once("open", () => ws.send(new Uint8Array([MessageType.sync, 9, 1, 2])));
    expect(await closeCode(ws)).toBe(CLOSE_CODES.badRequest);
  });

  it("closes connections that send unknown message types", async () => {
    const s = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/${uniqueRoom()}`);
    ws.once("open", () => ws.send(new Uint8Array([42])));
    expect(await closeCode(ws)).toBe(CLOSE_CODES.badRequest);
  });

  it("closes connections that send text messages", async () => {
    const s = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/${uniqueRoom()}`);
    ws.once("open", () => ws.send("hello"));
    expect(await closeCode(ws)).toBe(CLOSE_CODES.badRequest);
  });
});

describe("heartbeat", () => {
  it("terminates a client that stops answering pings", async () => {
    const s = await start({ heartbeatIntervalMs: 30 });
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/${uniqueRoom()}`, { autoPong: false });
    // 1006 = closed without a close frame, i.e. the server terminated the socket.
    expect(await closeCode(ws)).toBe(1006);
  });

  it("keeps a responsive client connected", async () => {
    const s = await start({ heartbeatIntervalMs: 30 });
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/${uniqueRoom()}`);
    await new Promise((r) => ws.once("open", r));
    await new Promise((r) => setTimeout(r, 200));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });
});
