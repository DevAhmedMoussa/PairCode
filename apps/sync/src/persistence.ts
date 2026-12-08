import * as Y from "yjs";
import { TIMINGS } from "@paircode/protocol";
import type { LockService } from "./bus.js";

/**
 * Storage for Yjs documents: an append-only log of updates, periodically compacted into
 * snapshots (spec "Persistence rules"). Two implementations: Prisma (production) and
 * in-memory (fast tests).
 */
export interface DocStore {
  /** Latest snapshot (if any) and every log row after it, oldest first. */
  load(docName: string): Promise<StoredDoc>;
  /** Appends one (merged) update; returns its log id. */
  append(docName: string, update: Uint8Array): Promise<bigint>;
  /**
   * Writes a snapshot covering log rows up to and including `upToId`, deletes those rows,
   * and drops unlabelled snapshots older than `retainMs` (the newest is always kept).
   */
  compact(docName: string, snapshot: SnapshotInput, retainMs: number): Promise<void>;
}

export type StoredDoc = {
  snapshot: { state: Uint8Array; lastUpdateId: bigint; createdAt: Date } | null;
  updates: Array<{ id: bigint; update: Uint8Array }>;
};

export type SnapshotInput = {
  state: Uint8Array;
  stateVector: Uint8Array;
  upToId: bigint;
  label?: string;
};

export type PersistenceOptions = {
  flushMs?: number;
  flushMaxUpdates?: number;
  compactAfterRows?: number;
  compactAfterMs?: number;
  retainSnapshotsMs?: number;
  onError?: (err: unknown) => void;
  /** Called with the duration of every successful log write (metrics). */
  onFlush?: (seconds: number) => void;
};

export const PERSISTENCE_DEFAULTS = {
  flushMs: TIMINGS.persistFlushMs,
  flushMaxUpdates: TIMINGS.persistFlushMaxUpdates,
  compactAfterRows: 500,
  compactAfterMs: 10 * 60_000,
  retainSnapshotsMs: 30 * 24 * 60 * 60_000,
} as const;

/** Transaction origin for updates applied while loading: they must not be re-persisted. */
export const LOAD_ORIGIN = Symbol("load");

/** Builds a document from storage: snapshot first, then the later log rows in order. */
export async function loadDoc(
  store: DocStore,
  docName: string,
): Promise<{ doc: Y.Doc; logRows: number; lastId: bigint; lastSnapshotAt: number }> {
  const stored = await store.load(docName);
  const doc = new Y.Doc();
  if (stored.snapshot) Y.applyUpdate(doc, stored.snapshot.state, LOAD_ORIGIN);
  for (const row of stored.updates) Y.applyUpdate(doc, row.update, LOAD_ORIGIN);
  const lastId = stored.updates.at(-1)?.id ?? stored.snapshot?.lastUpdateId ?? 0n;
  return {
    doc,
    logRows: stored.updates.length,
    lastId,
    lastSnapshotAt: stored.snapshot?.createdAt.getTime() ?? Date.now(),
  };
}

/**
 * Write path for one document. Incoming updates are buffered and flushed as ONE merged
 * row every `flushMs` or `flushMaxUpdates` updates, whichever comes first. A crash loses
 * at most that window on the server; clients still hold those edits and resend them in
 * the next handshake, so nothing is lost overall.
 *
 * Flushes are serialised through a promise chain, so log rows are written in order.
 *
 * With several instances, only the one holding the document's persistence lock writes
 * (`writer`). The others drop what they would have buffered: the writer receives the same
 * updates through Redis. When an instance becomes the writer (the previous one crashed or
 * unloaded the room), it writes its whole state once, which covers anything the previous
 * writer had buffered but not flushed. Yjs ignores what Postgres already has on load.
 */
export class DocPersistence {
  private buffer: Uint8Array[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private active: boolean;
  private readonly opts: Required<Omit<PersistenceOptions, "onError" | "onFlush">> & {
    onError: (err: unknown) => void;
    onFlush: (seconds: number) => void;
  };

  constructor(
    private readonly store: DocStore,
    private readonly docName: string,
    private readonly doc: Y.Doc,
    state: { logRows: number; lastId: bigint; lastSnapshotAt: number },
    options: PersistenceOptions & { writer?: boolean } = {},
  ) {
    const { writer = true, ...rest } = options;
    this.opts = {
      ...PERSISTENCE_DEFAULTS,
      onError: (err) => console.error(`[persist ${docName}]`, err),
      onFlush: () => undefined,
      ...rest,
    };
    this.active = writer;
    this.logRows = state.logRows;
    this.lastId = state.lastId;
    this.lastSnapshotAt = state.lastSnapshotAt;
  }

  /** Whether this instance writes the document (holds its persistence lock). */
  get writer(): boolean {
    return this.active;
  }

  /**
   * Called when the persistence lock is gained or lost. Gaining it writes the full state
   * once; losing it drops the buffer (the new writer has, or will write, those updates).
   */
  setWriter(writer: boolean): void {
    if (writer === this.active) return;
    this.active = writer;
    if (writer) {
      this.buffer.push(Y.encodeStateAsUpdate(this.doc));
      void this.flush();
    } else {
      this.buffer = [];
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
    }
  }

  /** Log rows written since the last snapshot. */
  logRows: number;
  /** Id of the last log row written. */
  lastId: bigint;
  lastSnapshotAt: number;

  get pending(): number {
    return this.buffer.length;
  }

  enqueue(update: Uint8Array): void {
    if (!this.active) return;
    this.buffer.push(update);
    if (this.buffer.length >= this.opts.flushMaxUpdates) {
      void this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), this.opts.flushMs);
    }
  }

  /** Writes buffered updates (if any), then compacts if a threshold was crossed. */
  flush(): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      if (!this.active) return;
      if (this.buffer.length > 0) {
        const batch = this.buffer;
        this.buffer = [];
        const started = performance.now();
        try {
          this.lastId = await this.store.append(this.docName, Y.mergeUpdates(batch));
          this.logRows += 1;
          this.opts.onFlush((performance.now() - started) / 1000);
        } catch (err) {
          // Keep the updates for the next attempt rather than dropping them.
          this.buffer = batch.concat(this.buffer);
          this.opts.onError(err);
          return;
        }
      }
      const due =
        this.logRows >= this.opts.compactAfterRows ||
        (this.logRows > 0 && Date.now() - this.lastSnapshotAt >= this.opts.compactAfterMs);
      if (due) await this.compactNow();
    });
    return this.chain;
  }

  /** Flushes, then always snapshots (used when unloading and on shutdown). */
  async close(): Promise<void> {
    await this.flush();
    this.chain = this.chain.then(() =>
      this.active && this.logRows > 0 ? this.compactNow() : undefined,
    );
    await this.chain;
  }

  /**
   * The snapshot is taken from the in-memory doc, which may already include updates still
   * in the buffer. They are written later as log rows with ids > upToId and re-applied on
   * load; Yjs ignores updates it already has, so that is harmless.
   */
  private async compactNow(): Promise<void> {
    try {
      await this.store.compact(
        this.docName,
        {
          state: Y.encodeStateAsUpdate(this.doc),
          stateVector: Y.encodeStateVector(this.doc),
          upToId: this.lastId,
        },
        this.opts.retainSnapshotsMs,
      );
      this.logRows = 0;
      this.lastSnapshotAt = Date.now();
    } catch (err) {
      this.opts.onError(err);
    }
  }
}

/**
 * Keeps the persistence lock for one document while it is loaded: tries to take or extend
 * it every third of the TTL, so a holder renews twice before the lock could expire.
 *
 * If the lock service is unreachable we can't prove we still hold the lock. We keep the
 * last known answer until a full TTL has passed without a successful check, then stop
 * writing. Edits stay in memory (and in every client), and whoever gets the lock once
 * Redis is back writes its full state.
 */
export class PersistLease {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastOk = Date.now();
  private stopped = false;
  holder = false;
  onChange: (holder: boolean) => void = () => undefined;

  constructor(
    private readonly locks: LockService,
    readonly key: string,
    private readonly owner: string,
    private readonly ttlMs: number = TIMINGS.persistLockTtlMs,
  ) {}

  /** First attempt (awaited, so the caller knows whether it writes), then periodic renewal. */
  async start(): Promise<void> {
    await this.tick();
    if (this.stopped) return;
    this.timer = setInterval(() => void this.tick(), Math.max(10, Math.floor(this.ttlMs / 3)));
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    let holder: boolean;
    try {
      holder = await this.locks.hold(this.key, this.owner, this.ttlMs);
      this.lastOk = Date.now();
    } catch (err) {
      console.error(`[lock ${this.key}]`, (err as Error).message);
      if (Date.now() - this.lastOk < this.ttlMs) return;
      holder = false;
    }
    if (this.stopped || holder === this.holder) return;
    this.holder = holder;
    this.onChange(holder);
  }

  /** Stops renewing; with `release`, frees the lock at once so another instance can take it. */
  async stop(release: boolean): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (release && this.holder) {
      this.holder = false;
      await this.locks.release(this.key, this.owner).catch(() => undefined);
    }
  }
}

/** In-memory DocStore for tests. Mirrors the Prisma store's semantics. */
export class MemoryDocStore implements DocStore {
  private nextId = 1n;
  readonly updates = new Map<string, Array<{ id: bigint; update: Uint8Array }>>();
  readonly snapshots = new Map<
    string,
    Array<{ state: Uint8Array; lastUpdateId: bigint; createdAt: Date; label: string | null }>
  >();
  /** Optional artificial latency, to test messages that arrive while a doc is loading. */
  loadDelayMs = 0;

  async load(docName: string): Promise<StoredDoc> {
    if (this.loadDelayMs) await new Promise((r) => setTimeout(r, this.loadDelayMs));
    const snaps = this.snapshots.get(docName) ?? [];
    // Same rule as the Prisma store: the snapshot covering the most rows (latest on ties).
    const snapshot =
      snaps.reduce<(typeof snaps)[number] | null>(
        (best, s) => (best && best.lastUpdateId > s.lastUpdateId ? best : s),
        null,
      ) ?? null;
    const after = snapshot?.lastUpdateId ?? 0n;
    return {
      snapshot,
      updates: (this.updates.get(docName) ?? []).filter((u) => u.id > after),
    };
  }

  async append(docName: string, update: Uint8Array): Promise<bigint> {
    const id = this.nextId++;
    const list = this.updates.get(docName) ?? [];
    list.push({ id, update });
    this.updates.set(docName, list);
    return id;
  }

  async compact(docName: string, snap: SnapshotInput, retainMs: number): Promise<void> {
    const snaps = this.snapshots.get(docName) ?? [];
    snaps.push({
      state: snap.state,
      lastUpdateId: snap.upToId,
      createdAt: new Date(),
      label: snap.label ?? null,
    });
    const cutoff = Date.now() - retainMs;
    this.snapshots.set(
      docName,
      snaps.filter(
        (s, i) => i === snaps.length - 1 || s.label !== null || s.createdAt.getTime() >= cutoff,
      ),
    );
    this.updates.set(
      docName,
      (this.updates.get(docName) ?? []).filter((u) => u.id > snap.upToId),
    );
  }
}
