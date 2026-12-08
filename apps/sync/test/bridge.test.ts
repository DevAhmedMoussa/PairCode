import { afterEach, describe, expect, it } from "vitest";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { MessageType, parseServerBroadcast } from "@paircode/protocol";
import { MemoryAccessStore } from "../src/auth.js";
import {
  MemoryHub,
  MemoryLocks,
  RedisBus,
  RedisLocks,
  type Bus,
  type LockService,
  type MemoryBus,
} from "../src/bus.js";
import { MemoryDocStore, loadDoc, type DocStore } from "../src/persistence.js";
import {
  rawSocket,
  startTestEnv,
  waitFor,
  waitForSynced,
  type TestClient,
  type TestEnv,
} from "./helpers.js";

/** Wraps a store to count which instance appended what. */
class CountingStore implements DocStore {
  appends = 0;
  constructor(private readonly inner: DocStore) {}
  load(docName: string) {
    return this.inner.load(docName);
  }
  append(docName: string, update: Uint8Array) {
    this.appends += 1;
    return this.inner.append(docName, update);
  }
  compact(...args: Parameters<DocStore["compact"]>) {
    return this.inner.compact(...args);
  }
}

type Cluster = {
  a: TestEnv;
  b: TestEnv;
  storeA: CountingStore;
  storeB: CountingStore;
  shared: MemoryDocStore;
  locks: LockService;
  close: () => Promise<void>;
};

async function startCluster(
  opts: {
    buses?: [Bus, Bus];
    locks?: LockService;
    flushMs?: number;
    lockTtlMs?: number;
  } = {},
): Promise<Cluster & { hub: MemoryHub | null; busA: Bus; busB: Bus }> {
  const hub = opts.buses ? null : new MemoryHub();
  const [busA, busB] = opts.buses ?? [hub!.bus(), hub!.bus()];
  const locks = opts.locks ?? new MemoryLocks();
  const shared = new MemoryDocStore();
  const access = new MemoryAccessStore();
  const storeA = new CountingStore(shared);
  const storeB = new CountingStore(shared);
  const common = {
    access,
    locks,
    lockTtlMs: opts.lockTtlMs ?? 300,
    persistence: { flushMs: opts.flushMs ?? 20 },
  };
  const a = await startTestEnv({ ...common, store: storeA, bus: busA, instanceId: "sync-a" });
  const b = await startTestEnv({ ...common, store: storeB, bus: busB, instanceId: "sync-b" });
  return {
    a,
    b,
    hub,
    busA,
    busB,
    storeA,
    storeB,
    shared,
    locks,
    close: async () => {
      await Promise.allSettled([a.close(), b.close()]);
    },
  };
}

async function textOf(store: DocStore, room: string): Promise<string> {
  const { doc } = await loadDoc(store, room);
  return doc.getText("content").toString();
}

describe("Redis bridge between two in-process instances", () => {
  let cluster: Awaited<ReturnType<typeof startCluster>> | null = null;
  afterEach(async () => {
    await cluster?.close();
    cluster = null;
  });

  async function pair(): Promise<{ room: string; ana: TestClient; omar: TestClient }> {
    const room = cluster!.a.room();
    const ana = cluster!.a.client(room, await cluster!.a.token("ana"));
    const omar = cluster!.b.client(room, await cluster!.b.token("omar"));
    await Promise.all([waitForSynced(ana), waitForSynced(omar)]);
    return { room, ana, omar };
  }

  it("two users on different instances see each other's edits, cursors and summons", async () => {
    cluster = await startCluster();
    const { ana, omar } = await pair();

    ana.text.insert(0, "hello from A ");
    await waitFor(() => omar.text.toString() === "hello from A ");
    omar.text.insert(omar.text.length, "and B");
    await waitFor(() => ana.text.toString() === "hello from A and B");

    ana.provider.awareness.setLocalStateField("activeFileId", "f1");
    await waitFor(() =>
      [...omar.provider.awareness.getStates().values()].some(
        (s) => (s as { user?: { id?: string } }).user?.id === "ana",
      ),
    );
    // The server stamped ana's identity on A; B relays it unchanged.
    const anaState = [...omar.provider.awareness.getStates().values()].find(
      (s) => (s as { user?: { id?: string } }).user?.id === "ana",
    ) as { user: { name: string }; activeFileId: string };
    expect(anaState.user.name).toBe("User ana");
    expect(anaState.activeFileId).toBe("f1");

    // When ana leaves A, her cursor disappears on B too (no ghosts).
    const anaId = ana.doc.clientID;
    ana.destroy();
    await waitFor(() => !omar.provider.awareness.getStates().has(anaId));
  });

  it("relays room broadcasts with the identity stamped by the first instance", async () => {
    cluster = await startCluster();
    const project = cluster.a.room("project");
    const listener = rawSocket(
      cluster.b.server.port,
      `${project}?token=${await cluster.b.token("omar")}`,
    );
    const received: string[] = [];
    listener.ws.on("message", (data: Buffer) => {
      const dec = decoding.createDecoder(new Uint8Array(data));
      if (decoding.readVarUint(dec) === MessageType.broadcast)
        received.push(decoding.readVarString(dec));
    });
    const sender = rawSocket(
      cluster.a.server.port,
      `${project}?token=${await cluster.a.token("ana")}`,
    );
    await Promise.all([
      new Promise((r) => listener.ws.once("message", r)),
      new Promise((r) => sender.ws.once("message", r)),
    ]);
    await new Promise((r) => setTimeout(r, 30)); // both instances attached the room
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.broadcast);
    encoding.writeVarString(encoder, '{"kind":"summon","from":{"id":"omar"}}');
    sender.ws.send(encoding.toUint8Array(encoder));
    await waitFor(() => received.length === 1);
    expect(parseServerBroadcast(received[0]!)?.from).toMatchObject({ id: "ana", name: "User ana" });
    listener.ws.close();
    sender.ws.close();
  });

  it("an instance that missed messages catches up through the state-vector handshake", async () => {
    cluster = await startCluster();
    const { ana, omar } = await pair();
    cluster.hub!.dropping = true;
    ana.text.insert(0, "lost in transit");
    await new Promise((r) => setTimeout(r, 50));
    expect(omar.text.toString()).toBe("");
    cluster.hub!.dropping = false;
    (cluster.busB as MemoryBus).simulateReconnect();
    await waitFor(() => omar.text.toString() === "lost in transit");
  });

  it("a room loaded later on another instance gets edits not yet in Postgres", async () => {
    // A long flush window: A's edits are only in A's memory when B loads the room.
    cluster = await startCluster({ flushMs: 60_000 });
    const room = cluster.a.room();
    const ana = cluster.a.client(room, await cluster.a.token("ana"));
    await waitForSynced(ana);
    ana.text.insert(0, "unflushed");
    await waitFor(() => cluster!.a.server.rooms.get(room)?.doc.getText("content").length === 9);
    expect(await textOf(cluster.shared, room)).toBe("");

    const omar = cluster.b.client(room, await cluster.b.token("omar"));
    await waitFor(() => omar.text.toString() === "unflushed");
  });

  it("only the lock holder writes to Postgres: updates are never stored twice", async () => {
    cluster = await startCluster();
    const { room, ana, omar } = await pair();
    for (let i = 0; i < 20; i++) {
      ana.text.insert(ana.text.length, "a");
      omar.text.insert(0, "o");
      await new Promise((r) => setTimeout(r, 5));
    }
    await waitFor(() => ana.text.length === 40 && omar.text.length === 40);
    await new Promise((r) => setTimeout(r, 100)); // a few flush windows
    const writers = [cluster.storeA.appends, cluster.storeB.appends].filter((n) => n > 0);
    expect(writers).toHaveLength(1);
    expect(await textOf(cluster.shared, room)).toBe(ana.text.toString());
  });

  it("if the writer crashes with unflushed edits, the other instance takes over and saves them", async () => {
    cluster = await startCluster({ flushMs: 60_000, lockTtlMs: 300 });
    const { room, ana, omar } = await pair();
    expect(cluster.storeA.appends + cluster.storeB.appends).toBe(0); // nothing flushed yet
    // A loaded the room first, so A holds persist:{room}.
    expect((cluster.locks as MemoryLocks).ownerOf(`persist:${room}`)).toBe("sync-a");
    ana.text.insert(0, "typed on A ");
    omar.text.insert(0, "typed on B ");
    await waitFor(() => ana.text.length === 22 && omar.text.length === 22);

    await cluster.a.server.crash(); // kill -9: no flush, no release
    await waitFor(() => (cluster!.locks as MemoryLocks).ownerOf(`persist:${room}`) === "sync-b", {
      timeoutMs: 2000,
    });
    // B wrote its whole state on taking over: nothing typed on A is lost.
    await waitFor(() => cluster!.storeB.appends > 0, { timeoutMs: 1000 });
    expect((await textOf(cluster.shared, room)).length).toBe(22);
    expect(await textOf(cluster.shared, room)).toBe(omar.text.toString());
  });

  it("graceful shutdown releases the lock at once so the other instance writes", async () => {
    cluster = await startCluster({ lockTtlMs: 60_000 });
    const { room, omar } = await pair();
    expect((cluster.locks as MemoryLocks).ownerOf(`persist:${room}`)).toBe("sync-a");
    omar.text.insert(0, "typed before A stops");
    await waitFor(() => cluster!.a.server.rooms.get(room)?.doc.getText("content").length === 20);
    await cluster.a.close();
    // Released, not left to expire: with a 60 s TTL, B would otherwise wait up to a minute.
    expect((cluster.locks as MemoryLocks).ownerOf(`persist:${room}`)).toBeNull();
    // A flushed and snapshotted before releasing.
    expect(await textOf(cluster.shared, room)).toBe("typed before A stops");
  });
});

const REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!REDIS_URL)("Redis bridge over a real Redis", () => {
  it("two instances share a room through Redis pub/sub and locks", async () => {
    const busA = new RedisBus(REDIS_URL!);
    const busB = new RedisBus(REDIS_URL!);
    const cluster = await startCluster({
      buses: [busA, busB],
      locks: new RedisLocks(busA.commands),
    });
    try {
      const room = cluster.a.room();
      const ana = cluster.a.client(room, await cluster.a.token("ana"));
      const omar = cluster.b.client(room, await cluster.b.token("omar"));
      await Promise.all([waitForSynced(ana), waitForSynced(omar)]);
      ana.text.insert(0, "via redis");
      await waitFor(() => omar.text.toString() === "via redis");
      omar.text.insert(0, ">> ");
      await waitFor(() => ana.text.toString() === ">> via redis");
      await waitFor(() => cluster.storeA.appends + cluster.storeB.appends > 0);
      expect([cluster.storeA.appends, cluster.storeB.appends].filter((n) => n > 0)).toHaveLength(1);
    } finally {
      await cluster.close();
      await busA.close();
      await busB.close();
    }
  });
});
