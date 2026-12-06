import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import { CLOSE_CODES, MessageType } from "@paircode/protocol";
import { parseConnectionUrl, roomNameFromUrl } from "../src/connection.js";
import { Room, type Peer } from "../src/rooms.js";
import { MemoryDocStore } from "../src/persistence.js";
import { rawSocket, startTestEnv, type TestEnv, waitFor, waitForSynced } from "./helpers.js";

let env: TestEnv | undefined;

afterEach(async () => {
  await env?.close();
  env = undefined;
});

async function start(opts: Parameters<typeof startTestEnv>[0] = {}): Promise<TestEnv> {
  env = await startTestEnv(opts);
  return env;
}

function closeCode(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once("close", (code) => resolve(code)));
}

describe("sync handshake", () => {
  it("sends existing content to a late joiner", async () => {
    const e = await start();
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    await waitForSynced(a);
    a.text.insert(0, "hello world");

    const b = e.client(room, await e.token("b"));
    await waitForSynced(b);
    await waitFor(() => b.text.toString() === "hello world");
  });

  it("relays live edits between clients", async () => {
    const e = await start();
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    const b = e.client(room, await e.token("b"));
    await Promise.all([waitForSynced(a), waitForSynced(b)]);

    a.text.insert(0, "abc");
    await waitFor(() => b.text.toString() === "abc");
    b.text.insert(3, "def");
    await waitFor(() => a.text.toString() === "abcdef");
  });

  it("merges edits made while a client was disconnected (step 2 in both directions)", async () => {
    const e = await start();
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    const b = e.client(room, await e.token("b"));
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

  it("keeps the room while empty, then unloads it after the idle timeout", async () => {
    const e = await start({ roomIdleMs: 100, store: null });
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    await waitForSynced(a);
    a.text.insert(0, "kept");
    a.destroy();

    await waitFor(() => e.server.rooms.get(room)?.size === 0);
    const b = e.client(room, await e.token("b"));
    await waitForSynced(b);
    await waitFor(() => b.text.toString() === "kept");
    b.destroy();

    await waitFor(() => e.server.rooms.get(room) === undefined, { timeoutMs: 2000 });
  });

  it("replays messages that arrive while the document is still loading", async () => {
    const store = new MemoryDocStore();
    store.loadDelayMs = 150;
    const e = await start({ store });
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    // Edit before the handshake completes: the update reaches the server mid-load.
    a.text.insert(0, "early bird");
    await waitForSynced(a);
    await waitFor(
      () => e.server.rooms.get(room)?.doc.getText("content").toString() === "early bird",
    );
  });
});

describe("awareness", () => {
  it("shares presence and removes it when the socket closes", async () => {
    const e = await start();
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    const b = e.client(room, await e.token("b"));
    await Promise.all([waitForSynced(a), waitForSynced(b)]);

    a.provider.awareness.setLocalStateField("activeFileId", "f1");
    const aId = a.doc.clientID;
    await waitFor(() => b.provider.awareness.getStates().has(aId));
    expect(b.provider.awareness.getStates().get(aId)).toMatchObject({ activeFileId: "f1" });

    // Simulate a crash: no goodbye message from the client, the server must clean up.
    (a.provider.ws as unknown as WebSocket).terminate();
    a.provider.shouldConnect = false;
    await waitFor(() => !b.provider.awareness.getStates().has(aId), { timeoutMs: 2000 });
  });

  it("tells a new joiner who is already present", async () => {
    const e = await start();
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    await waitForSynced(a);
    a.provider.awareness.setLocalStateField("activeFileId", "f1");
    await waitFor(() => e.server.rooms.get(room)!.awareness.getStates().has(a.doc.clientID));

    const b = e.client(room, await e.token("b"));
    await waitFor(() => b.provider.awareness.getStates().has(a.doc.clientID));
  });

  it("replaces the claimed user with the identity from the token", async () => {
    const e = await start();
    const room = e.room();
    const a = e.client(room, await e.token("a"));
    const b = e.client(room, await e.token("b"));
    await Promise.all([waitForSynced(a), waitForSynced(b)]);

    // a pretends to be b, with a different name and colour
    a.provider.awareness.setLocalStateField("user", {
      id: "b",
      name: "Someone Else",
      avatarUrl: "",
      color: "#000000",
    });
    await waitFor(() => b.provider.awareness.getStates().has(a.doc.clientID));
    expect(b.provider.awareness.getStates().get(a.doc.clientID)).toMatchObject({
      user: { id: "a", name: "User a" },
    });
  });
});

describe("room logic", () => {
  const user = { id: "u", name: "U", avatarUrl: "", color: "#000000" };

  it("does not echo a document update back to its author", () => {
    const room = new Room("file:unit");
    const sentTo = { a: [] as Uint8Array[], b: [] as Uint8Array[] };
    const a: Peer = { user, role: "EDITOR", send: (m) => sentTo.a.push(m) };
    const b: Peer = { user, role: "EDITOR", send: (m) => sentTo.b.push(m) };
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

  it("parses room names and tokens from the URL", () => {
    expect(roomNameFromUrl("/file:demo")).toBe("file:demo");
    expect(parseConnectionUrl("/project:abc?token=x.y.z")).toEqual({
      roomName: "project:abc",
      token: "x.y.z",
    });
    expect(roomNameFromUrl("/file%3Ademo")).toBe("file:demo");
    expect(roomNameFromUrl("/")).toBeNull();
    expect(roomNameFromUrl("/file:../etc")).toBeNull();
    expect(roomNameFromUrl("/%E0%A4%A")).toBeNull();
  });
});

describe("rejecting bad input", () => {
  async function authedSocket(e: TestEnv): Promise<{ ws: WebSocket; closed: Promise<number> }> {
    const socket = rawSocket(e.server.port, `${e.room()}?token=${await e.token("a")}`);
    await new Promise((r) => socket.ws.once("open", r));
    return socket;
  }

  it("closes connections to an invalid room", async () => {
    const e = await start();
    expect(await rawSocket(e.server.port, "not-a-room").closed).toBe(CLOSE_CODES.badRequest);
  });

  it("closes connections that send malformed binary messages", async () => {
    const e = await start();
    const { ws, closed } = await authedSocket(e);
    ws.send(new Uint8Array([MessageType.sync, 9, 1, 2]));
    expect(await closed).toBe(CLOSE_CODES.badRequest);
  });

  it("closes connections that send unknown message types", async () => {
    const e = await start();
    const { ws, closed } = await authedSocket(e);
    ws.send(new Uint8Array([42]));
    expect(await closed).toBe(CLOSE_CODES.badRequest);
  });

  it("closes connections that send text messages", async () => {
    const e = await start();
    const { ws, closed } = await authedSocket(e);
    ws.send("hello");
    expect(await closed).toBe(CLOSE_CODES.badRequest);
  });
});

describe("heartbeat", () => {
  it("terminates a client that stops answering pings", async () => {
    const e = await start({ heartbeatIntervalMs: 30 });
    const ws = new WebSocket(
      `ws://127.0.0.1:${e.server.port}/${e.room()}?token=${await e.token("a")}`,
      { autoPong: false },
    );
    // 1006 = closed without a close frame, i.e. the server terminated the socket.
    expect(await closeCode(ws)).toBe(1006);
  });

  it("keeps a responsive client connected", async () => {
    const e = await start({ heartbeatIntervalMs: 30 });
    const ws = new WebSocket(
      `ws://127.0.0.1:${e.server.port}/${e.room()}?token=${await e.token("a")}`,
    );
    await new Promise((r) => ws.once("open", r));
    await new Promise((r) => setTimeout(r, 200));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });
});
