import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { DocPersistence, LOAD_ORIGIN, MemoryDocStore, loadDoc } from "../src/persistence.js";
import { startTestEnv, type TestEnv, waitFor, waitForSynced } from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

/** A doc wired to a DocPersistence the way Room wires it. */
async function setup(
  store = new MemoryDocStore(),
  opts: ConstructorParameters<typeof DocPersistence>[4] = {},
) {
  const loaded = await loadDoc(store, "file:x");
  const persistence = new DocPersistence(store, "file:x", loaded.doc, loaded, opts);
  loaded.doc.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin !== LOAD_ORIGIN) persistence.enqueue(u);
  });
  return { store, doc: loaded.doc, text: loaded.doc.getText("content"), persistence };
}

async function reload(store: MemoryDocStore): Promise<string> {
  return (await loadDoc(store, "file:x")).doc.getText("content").toString();
}

describe("write path: buffered, merged flushes", () => {
  it("writes nothing until the 500 ms window ends, then ONE merged row", async () => {
    vi.useFakeTimers();
    const { store, text } = await setup();
    for (const ch of "hello") text.insert(text.length, ch);
    expect(store.updates.get("file:x")).toBeUndefined();

    await vi.advanceTimersByTimeAsync(500);
    expect(store.updates.get("file:x")).toHaveLength(1);
    expect(await reload(store)).toBe("hello");
  });

  it("flushes early once 100 updates are buffered", async () => {
    vi.useFakeTimers();
    const { store, text } = await setup();
    for (let i = 0; i < 100; i++) text.insert(text.length, "x");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.updates.get("file:x")).toHaveLength(1);
  });

  it("keeps updates and retries when a write fails", async () => {
    const store = new MemoryDocStore();
    const errors: unknown[] = [];
    const { text, persistence } = await setup(store, { onError: (e) => errors.push(e) });
    const append = store.append.bind(store);
    store.append = async () => {
      throw new Error("db down");
    };
    text.insert(0, "precious");
    await persistence.flush();
    expect(errors).toHaveLength(1);
    expect(persistence.pending).toBe(1);

    store.append = append;
    await persistence.flush();
    expect(await reload(store)).toBe("precious");
  });
});

describe("compaction", () => {
  it("snapshots after N log rows and deletes the rows it covers, content unchanged", async () => {
    const { store, text, persistence } = await setup(new MemoryDocStore(), { compactAfterRows: 5 });
    for (let i = 0; i < 4; i++) {
      text.insert(text.length, `line ${i}\n`);
      text.delete(0, 1);
      await persistence.flush();
    }
    expect(store.snapshots.get("file:x")).toBeUndefined();
    const before = await reload(store);

    text.insert(text.length, "fifth");
    await persistence.flush();
    expect(store.snapshots.get("file:x")).toHaveLength(1);
    expect(store.updates.get("file:x")).toHaveLength(0);
    expect(await reload(store)).toBe(before + "fifth");
  });

  it("snapshots when 10 minutes have passed since the last one", async () => {
    vi.useFakeTimers();
    const { store, text, persistence } = await setup(new MemoryDocStore(), {
      compactAfterMs: 600_000,
    });
    text.insert(0, "a");
    await persistence.flush();
    expect(store.snapshots.get("file:x")).toBeUndefined();
    vi.setSystemTime(Date.now() + 600_000);
    text.insert(1, "b");
    await persistence.flush();
    expect(store.snapshots.get("file:x")).toHaveLength(1);
  });

  it("loading = latest snapshot + later rows, byte-for-byte the same document", async () => {
    const { store, doc, text, persistence } = await setup(new MemoryDocStore(), {
      compactAfterRows: 3,
    });
    for (let i = 0; i < 10; i++) {
      text.insert(Math.floor(text.length / 2), `${i}`.repeat(3));
      if (i % 3 === 0) text.delete(0, 1);
      await persistence.flush();
    }
    const reloaded = (await loadDoc(store, "file:x")).doc;
    expect(Y.encodeStateVector(reloaded)).toEqual(Y.encodeStateVector(doc));
    expect(reloaded.getText("content").toString()).toBe(text.toString());
  });

  it("loads from the snapshot covering the most rows, even if a newer one covers fewer", async () => {
    // A named version (written by the web app) can be inserted after a compaction although
    // it was built from an older read of the log. Loading must not use it as the base.
    const { store, text, persistence } = await setup(new MemoryDocStore(), {
      compactAfterRows: 1_000,
    });
    text.insert(0, "first ");
    await persistence.flush();
    const stale = (await loadDoc(store, "file:x")).doc; // the web app's read: rows <= X
    const staleUpTo = persistence.lastId;
    text.insert(text.length, "second");
    await persistence.close(); // compaction: snapshot up to Y, rows <= Y deleted
    await store.compact(
      "file:x",
      {
        state: Y.encodeStateAsUpdate(stale),
        stateVector: Y.encodeStateVector(stale),
        upToId: staleUpTo,
        label: "named",
      },
      60_000,
    );
    expect(await reload(store)).toBe("first second");
  });

  it("keeps labelled snapshots and the newest one; drops old unlabelled ones", async () => {
    const store = new MemoryDocStore();
    const state = Y.encodeStateAsUpdate(new Y.Doc());
    const sv = Y.encodeStateVector(new Y.Doc());
    await store.compact(
      "file:x",
      { state, stateVector: sv, upToId: 0n, label: "before refactor" },
      0,
    );
    await store.compact("file:x", { state, stateVector: sv, upToId: 0n }, 0);
    await new Promise((r) => setTimeout(r, 5));
    await store.compact("file:x", { state, stateVector: sv, upToId: 0n }, 1);
    expect(store.snapshots.get("file:x")!.map((s) => s.label)).toEqual(["before refactor", null]);
  });
});

describe("through the server", () => {
  let env: TestEnv | undefined;
  afterEach(async () => {
    await env?.close();
    env = undefined;
  });

  it("restarting the sync server loses no content", async () => {
    const store = new MemoryDocStore();
    env = await startTestEnv({ store });
    const room = env.room();
    const a = env.client(room, await env.token("a"));
    await waitForSynced(a);
    a.text.insert(0, "survives restarts");
    const e = env;
    await waitFor(
      () => e.server.rooms.get(room)?.doc.getText("content").toString() === "survives restarts",
    );

    // Graceful stop flushes; the client is gone too, so only storage can provide the text.
    a.provider.shouldConnect = false;
    await env.close();

    env = await startTestEnv({ store, access: e.access });
    const b = env.client(room, await env.token("b"));
    await waitForSynced(b);
    expect(b.text.toString()).toBe("survives restarts");
  });

  it("unloading an idle room flushes and snapshots it", async () => {
    const store = new MemoryDocStore();
    env = await startTestEnv({ store, roomIdleMs: 50 });
    const room = env.room();
    const a = env.client(room, await env.token("a"));
    await waitForSynced(a);
    a.text.insert(0, "idle");
    a.destroy();
    const e = env;
    await waitFor(() => e.server.rooms.get(room) === undefined, { timeoutMs: 2000 });
    expect(store.snapshots.get(room)).toHaveLength(1);
    expect((await loadDoc(store, room)).doc.getText("content").toString()).toBe("idle");
  });

  it("a join during unloading waits and sees everything that was flushed", async () => {
    const store = new MemoryDocStore();
    env = await startTestEnv({ store, roomIdleMs: 20 });
    const room = env.room();
    for (let i = 0; i < 5; i++) {
      const c = env.client(room, await env.token("a"));
      await waitForSynced(c);
      c.text.insert(c.text.length, `${i}`);
      await new Promise((r) => setTimeout(r, 15 + i * 4)); // straddle the unload window
      c.destroy();
    }
    const last = env.client(room, await env.token("a"));
    await waitForSynced(last);
    await waitFor(() => last.text.length === 5);
    expect([...last.text.toString()].sort().join("")).toBe("01234");
  });
});
