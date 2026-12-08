import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import {
  CLOSE_CODES,
  MessageType,
  SyncStep,
  TIMINGS,
  canEdit,
  parseClientBroadcast,
  parseRoom,
  type AwarenessUser,
  type Role,
  type ServerBroadcast,
} from "@paircode/protocol";
import { guardAwarenessUpdate } from "./awareness-guard.js";
import type { LockService } from "./bus.js";
import {
  CloseError,
  DEFAULT_ROOM_LIMITS,
  DocSize,
  RateLimitedError,
  RoomFullError,
  TokenBucket,
  TooLargeError,
  type RoomLimits,
} from "./limits.js";
import { projectUpdateError } from "./project-guard.js";
import {
  DocPersistence,
  LOAD_ORIGIN,
  PersistLease,
  loadDoc,
  type DocStore,
  type PersistenceOptions,
} from "./persistence.js";
import type { RedisBridge } from "./redis-bridge.js";
import { wouldChange } from "./viewer-guard.js";

/**
 * One authenticated connection, as the room sees it. In production it wraps a WebSocket;
 * in tests it can be a plain object. Keeping the room logic socket-free makes it easy to
 * test and explain.
 */
export interface Peer {
  /**
   * `ephemeral` marks messages that may be dropped under backpressure (awareness and
   * broadcasts). Document updates never are.
   */
  send(message: Uint8Array, ephemeral?: boolean): void;
  /** Identity from the verified token: used for awareness, never the client's own claim. */
  readonly user: AwarenessUser;
  /** Current role, read from Postgres when the connection joined. */
  readonly role: Role;
}

/** Malformed input: the connection is closed with 4400. */
export class ProtocolError extends CloseError {
  constructor(message: string) {
    super(CLOSE_CODES.badRequest, message);
  }
}
/** A viewer kept trying to edit: the connection is closed with 4003. */
export class ForbiddenError extends CloseError {
  constructor(message: string) {
    super(CLOSE_CODES.forbidden, message);
  }
}

/** Viewers whose edits we drop this many times are disconnected (spec: "repeated attempts"). */
export const MAX_VIEWER_VIOLATIONS = 3;
/** A peer may send one room broadcast ("Bring everyone here") this often; extras are dropped. */
export const BROADCAST_INTERVAL_MS = 2_000;
/** "Refresh" nudges (comments, chat) a peer may send per second; extras are dropped. */
export const REFRESH_PER_SECOND = 5;

/** Checks an editor's update before it is applied; returns why it is refused, or null. */
export type UpdateValidator = (doc: Y.Doc, update: Uint8Array) => string | null;

/** How a room reaches the same room on other instances (the Redis bridge sets it). */
export interface RoomLink {
  publishUpdate(update: Uint8Array): void;
  publishAwareness(update: Uint8Array): void;
  publishBroadcast(message: ServerBroadcast): void;
}

/** Transaction/awareness origin for changes that came from another instance. */
export const REMOTE_ORIGIN = Symbol("remote");

export type RoomOptions = {
  limits?: Partial<RoomLimits>;
  /** Receives the time from receiving an update to the last local send (metrics). */
  onFanout?: (source: "local" | "remote", seconds: number) => void;
};

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };
type PeerState = {
  clientIds: Set<number>;
  violations: number;
  lastBroadcastAt: number;
  refreshes: TokenBucket;
  updates: TokenBucket;
};

/**
 * One collaborative document plus everyone connected to it on this instance.
 *
 * The server keeps its own replica of the Y.Doc. That replica is what lets a late joiner
 * catch up (the handshake diffs against it) and what gets persisted. Other instances hold
 * replicas of the same room; `link` keeps them in step.
 */
export class Room {
  readonly awareness: Awareness;
  private readonly peers = new Map<Peer, PeerState>();
  /** Awareness client ids announced by other instances, with the user who owns each. */
  private readonly remoteOwners = new Map<number, string>();
  private readonly limits: RoomLimits;
  private readonly docSize: DocSize;
  private readonly onFanout: NonNullable<RoomOptions["onFanout"]>;

  /** Project rooms validate file-tree updates; file rooms accept any text edit. */
  private readonly validate: UpdateValidator | null;

  /** Set by the Redis bridge while the room is attached; null on a single instance. */
  link: RoomLink | null = null;
  /** The persistence lock for this document, when several instances may write it. */
  lease: PersistLease | null = null;

  constructor(
    readonly name: string,
    readonly doc: Y.Doc = new Y.Doc(),
    readonly persistence: DocPersistence | null = null,
    options: RoomOptions = {},
  ) {
    this.validate = parseRoom(name)?.kind === "project" ? projectUpdateError : null;
    this.limits = { ...DEFAULT_ROOM_LIMITS, ...options.limits };
    this.docSize = new DocSize(doc, this.limits.maxDocumentBytes);
    this.onFanout = options.onFanout ?? (() => undefined);
    this.awareness = new Awareness(doc);
    // The server is not a user: it has no cursor or presence of its own.
    this.awareness.setLocalState(null);

    // Fires for every change applied to the server's replica, whatever its source.
    // `origin` is the peer whose message caused it (or REMOTE_ORIGIN / LOAD_ORIGIN), so we
    // can skip echoing it to its author and avoid re-publishing what came from Redis.
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === LOAD_ORIGIN) return;
      this.docSize.grow(update.length);
      this.persistence?.enqueue(update);
      const message = encodeDocUpdate(update);
      for (const peer of this.peers.keys()) {
        if (peer !== origin) peer.send(message);
      }
      if (origin !== REMOTE_ORIGIN) this.link?.publishUpdate(update);
    });

    // Fires on every awareness update, including the 15 s keep-alive renewals clients send.
    this.awareness.on("update", ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
      const owned = this.peers.get(origin as Peer)?.clientIds;
      if (owned) {
        for (const id of [...added, ...updated]) {
          // A reconnecting tab may claim its id from its own stale socket (here or on
          // another instance): move ownership, so closing the stale socket doesn't remove
          // the live cursor.
          for (const other of this.peers.values()) other.clientIds.delete(id);
          this.remoteOwners.delete(id);
          owned.add(id);
        }
        for (const id of removed) owned.delete(id);
      } else if (origin === REMOTE_ORIGIN) {
        const states = this.awareness.getStates();
        for (const id of [...added, ...updated]) {
          const owner = (states.get(id) as { user?: { id?: unknown } } | undefined)?.user?.id;
          if (typeof owner === "string") this.remoteOwners.set(id, owner);
        }
        for (const id of removed) this.remoteOwners.delete(id);
      }
      const changed = [...added, ...updated, ...removed];
      const message = encodeAwarenessMessage(this.awareness, changed);
      // Sent to everyone, *including* the sender: y-websocket clients reconnect if they hear
      // nothing for 30 s, and a lone user's own renewals echoed back keep the link alive.
      for (const peer of this.peers.keys()) peer.send(message, true);
      // Our own peers' changes (and their departure, origin null) go to other instances.
      // Remote changes came from there; "timeout" removals happen on every instance anyway.
      if (origin !== REMOTE_ORIGIN && origin !== "timeout") {
        this.link?.publishAwareness(encodeAwarenessUpdate(this.awareness, changed));
      }
    });
  }

  get size(): number {
    return this.peers.size;
  }

  /** Upper bound of the document's encoded size (docs_in_memory_bytes). */
  get bytes(): number {
    return this.docSize.estimate;
  }

  /**
   * Step 1 of the handshake: tell the new peer what we have and who is here. Throws
   * RoomFullError when an editor would exceed the per-room editor limit on this instance.
   */
  join(peer: Peer): void {
    if (canEdit(peer.role)) {
      const editors = new Set<string>();
      for (const other of this.peers.keys()) {
        if (canEdit(other.role)) editors.add(other.user.id);
      }
      // A second tab of someone already editing doesn't count twice.
      if (!editors.has(peer.user.id) && editors.size >= this.limits.maxEditors) {
        throw new RoomFullError();
      }
    }
    this.peers.set(peer, {
      clientIds: new Set(),
      violations: 0,
      lastBroadcastAt: 0,
      refreshes: new TokenBucket(REFRESH_PER_SECOND),
      updates: new TokenBucket(this.limits.maxUpdatesPerSecond),
    });

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.sync);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    peer.send(encoding.toUint8Array(encoder));

    const clients = [...this.awareness.getStates().keys()];
    if (clients.length > 0) {
      peer.send(encodeAwarenessMessage(this.awareness, clients), true);
    }
  }

  /**
   * Handles one binary message from a peer. Throws a CloseError (ProtocolError, Forbidden,
   * RateLimited, TooLarge) when the connection must end; its code is the close code.
   */
  handleMessage(peer: Peer, data: Uint8Array): void {
    const state = this.peers.get(peer);
    if (!state) throw new ProtocolError("peer has not joined this room");
    try {
      const decoder = decoding.createDecoder(data);
      const type = decoding.readVarUint(decoder);
      switch (type) {
        case MessageType.sync:
          this.handleSync(peer, state, decoder);
          break;
        case MessageType.awareness: {
          const guarded = guardAwarenessUpdate(
            decoding.readVarUint8Array(decoder),
            peer.user,
            (clientId) => {
              // Another user's cursor is off limits; the same user on a new socket may take over.
              const owner = this.ownerOf(clientId);
              if (owner !== undefined) return owner !== peer && owner.user.id !== peer.user.id;
              const remote = this.remoteOwners.get(clientId);
              return remote !== undefined && remote !== peer.user.id;
            },
          );
          if (guarded) applyAwarenessUpdate(this.awareness, guarded, peer);
          break;
        }
        case MessageType.queryAwareness:
          peer.send(
            encodeAwarenessMessage(this.awareness, [...this.awareness.getStates().keys()]),
            true,
          );
          break;
        case MessageType.broadcast:
          this.handleBroadcast(peer, state, decoding.readVarString(decoder));
          break;
        default:
          throw new ProtocolError(`unknown message type ${type}`);
      }
    } catch (err) {
      if (err instanceof CloseError) throw err;
      throw new ProtocolError(`malformed message: ${(err as Error).message}`);
    }
  }

  /**
   * The sync protocol, by hand rather than through syncProtocol.readSyncMessage, so every
   * update passes our checks before it touches the document:
   *   step 1 -> reply with step 2 (everyone, viewers included: that is how they read);
   *   step 2 / update -> rate limit (50/s per connection), then
   *     from an editor: size limit, validation (project rooms), apply with origin = peer,
   *       which the doc "update" handler uses to skip echoing it back;
   *     from a viewer: never applied (see below).
   */
  private handleSync(peer: Peer, state: PeerState, decoder: decoding.Decoder): void {
    const step = decoding.readVarUint(decoder);
    if (step === SyncStep.step1) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, MessageType.sync);
      syncProtocol.writeSyncStep2(reply, this.doc, decoding.readVarUint8Array(decoder));
      peer.send(encoding.toUint8Array(reply));
      return;
    }
    if (step !== SyncStep.step2 && step !== SyncStep.update) {
      throw new ProtocolError(`unknown sync step ${step}`);
    }
    if (!state.updates.take()) throw new RateLimitedError();
    const update = decoding.readVarUint8Array(decoder);

    if (canEdit(peer.role)) {
      if (!this.docSize.allows(update.length) && wouldChange(this.doc, update)) {
        throw new TooLargeError();
      }
      const refused = this.validate?.(this.doc, update);
      if (refused) throw new ProtocolError(`update refused: ${refused}`);
      const started = performance.now();
      Y.applyUpdate(this.doc, update, peer);
      this.onFanout("local", (performance.now() - started) / 1000);
      return;
    }

    // Viewer: never applied.
    if (!wouldChange(this.doc, update)) return; // a harmless handshake reply
    state.violations += 1;
    if (state.violations >= MAX_VIEWER_VIOLATIONS) {
      throw new ForbiddenError("viewer attempted to edit");
    }
  }

  /**
   * Stateless room messages: "Bring everyone here" and refresh nudges (comments, chat). The
   * sender's identity is stamped here from the verified token, so nobody can summon the room
   * in someone else's name. Too frequent ones (summon: 1 per 2 s; refresh: 5 per second) are
   * dropped silently rather than disconnecting: they're harmless.
   */
  private handleBroadcast(peer: Peer, state: PeerState, json: string): void {
    const message = parseClientBroadcast(json);
    if (!message) throw new ProtocolError("unknown broadcast");
    const now = Date.now();
    if (message.kind === "summon") {
      if (now - state.lastBroadcastAt < BROADCAST_INTERVAL_MS) return;
      state.lastBroadcastAt = now;
    } else if (!state.refreshes.take()) {
      return;
    }
    const relayed: ServerBroadcast = { ...message, from: peer.user, at: now };
    const bytes = encodeBroadcast(relayed);
    for (const other of this.peers.keys()) {
      if (other !== peer) other.send(bytes, true);
    }
    this.link?.publishBroadcast(relayed);
  }

  // --- From other instances (via the Redis bridge) -------------------------------------

  /** Already validated by the instance that received it from its author. */
  applyRemoteUpdate(update: Uint8Array): void {
    const started = performance.now();
    Y.applyUpdate(this.doc, update, REMOTE_ORIGIN);
    this.onFanout("remote", (performance.now() - started) / 1000);
  }

  applyRemoteAwareness(update: Uint8Array): void {
    applyAwarenessUpdate(this.awareness, update, REMOTE_ORIGIN);
  }

  applyRemoteBroadcast(message: ServerBroadcast): void {
    const bytes = encodeBroadcast(message);
    for (const peer of this.peers.keys()) peer.send(bytes, true);
  }

  /** Awareness of this instance's own peers, for an instance that just joined the room. */
  localAwarenessUpdate(): Uint8Array | null {
    const ids: number[] = [];
    for (const state of this.peers.values()) ids.push(...state.clientIds);
    return ids.length > 0 ? encodeAwarenessUpdate(this.awareness, ids) : null;
  }

  private ownerOf(clientId: number): Peer | undefined {
    for (const [peer, state] of this.peers) {
      if (state.clientIds.has(clientId)) return peer;
    }
    return undefined;
  }

  /** Removes the peer and broadcasts the removal of its cursors so no ghosts remain. */
  leave(peer: Peer): void {
    const state = this.peers.get(peer);
    if (!state) return;
    this.peers.delete(peer);
    if (state.clientIds.size > 0) removeAwarenessStates(this.awareness, [...state.clientIds], null);
  }

  destroy(): void {
    this.awareness.destroy();
    this.doc.destroy();
  }
}

export type RoomManagerOptions = {
  idleMs?: number;
  store?: DocStore | null;
  persistence?: PersistenceOptions;
  /** Connects rooms to the same rooms on other instances; null on a single instance. */
  bridge?: RedisBridge | null;
  /** Persistence locks; null means this instance always writes (single instance). */
  locks?: LockService | null;
  instanceId?: string;
  lockTtlMs?: number;
  room?: RoomOptions;
};

/**
 * Loads rooms from storage on first join and unloads them after they have been empty for
 * `idleMs` (spec: 60 s): flush, snapshot, then drop from memory.
 *
 * Concurrency rules:
 *   - several sockets joining a cold room share ONE load (the `loading` map);
 *   - a join that arrives while the room is unloading waits for the unload to finish and
 *     then loads it fresh, so no update can slip in between the final flush and destroy.
 */
export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly loading = new Map<string, Promise<Room>>();
  private readonly unloading = new Map<string, Promise<void>>();
  private readonly unloadTimers = new Map<string, NodeJS.Timeout>();
  private readonly idleMs: number;
  private readonly store: DocStore | null;
  private readonly persistenceOptions: PersistenceOptions;
  private readonly bridge: RedisBridge | null;
  private readonly locks: LockService | null;
  private readonly instanceId: string;
  private readonly lockTtlMs: number;
  private readonly roomOptions: RoomOptions;

  constructor(options: RoomManagerOptions = {}) {
    this.idleMs = options.idleMs ?? TIMINGS.docUnloadIdleMs;
    this.store = options.store ?? null;
    this.persistenceOptions = options.persistence ?? {};
    this.bridge = options.bridge ?? null;
    this.locks = options.locks ?? null;
    this.instanceId = options.instanceId ?? "local";
    this.lockTtlMs = options.lockTtlMs ?? TIMINGS.persistLockTtlMs;
    this.roomOptions = options.room ?? {};
  }

  get count(): number {
    return this.rooms.size;
  }

  get(name: string): Room | undefined {
    return this.rooms.get(name);
  }

  /** Sum of loaded documents' sizes (upper bound). */
  get bytes(): number {
    let total = 0;
    for (const room of this.rooms.values()) total += room.bytes;
    return total;
  }

  /** Documents this instance currently writes to Postgres. */
  get writers(): number {
    let total = 0;
    for (const room of this.rooms.values()) if (room.persistence?.writer) total += 1;
    return total;
  }

  async join(name: string, peer: Peer): Promise<Room> {
    const room = await this.open(name);
    try {
      room.join(peer);
    } catch (err) {
      this.scheduleUnload(room);
      throw err;
    }
    return room;
  }

  private async open(name: string): Promise<Room> {
    const timer = this.unloadTimers.get(name);
    if (timer) {
      clearTimeout(timer);
      this.unloadTimers.delete(name);
    }
    await this.unloading.get(name);
    const existing = this.rooms.get(name);
    if (existing) return existing;

    let pending = this.loading.get(name);
    if (!pending) {
      pending = this.load(name).finally(() => this.loading.delete(name));
      this.loading.set(name, pending);
    }
    return pending;
  }

  private async load(name: string): Promise<Room> {
    let room: Room;
    if (this.store) {
      const loaded = await loadDoc(this.store, name);
      // Take the persistence lock before deciding whether we write. Gaining it *later*
      // writes the full state (see DocPersistence.setWriter); gaining it now doesn't need
      // to, because we just loaded exactly what Postgres has.
      let lease: PersistLease | null = null;
      if (this.locks) {
        lease = new PersistLease(this.locks, `persist:${name}`, this.instanceId, this.lockTtlMs);
        await lease.start();
      }
      const persistence = new DocPersistence(this.store, name, loaded.doc, loaded, {
        ...this.persistenceOptions,
        writer: lease ? lease.holder : true,
      });
      if (lease) lease.onChange = (holder) => persistence.setWriter(holder);
      room = new Room(name, loaded.doc, persistence, this.roomOptions);
      room.lease = lease;
    } else {
      room = new Room(name, new Y.Doc(), null, this.roomOptions);
    }
    this.rooms.set(name, room);
    // Not awaited: joins never wait on Redis. The bridge subscribes, then catches up.
    this.bridge?.attach(room).catch((err: unknown) => {
      console.error(`[bridge] attach ${name} failed:`, (err as Error).message);
    });
    return room;
  }

  leave(room: Room, peer: Peer): void {
    room.leave(peer);
    this.scheduleUnload(room);
  }

  private scheduleUnload(room: Room): void {
    if (room.size > 0 || this.unloadTimers.has(room.name)) return;
    const timer = setTimeout(() => {
      this.unloadTimers.delete(room.name);
      if (room.size === 0 && this.rooms.get(room.name) === room) void this.unload(room);
    }, this.idleMs);
    timer.unref();
    this.unloadTimers.set(room.name, timer);
  }

  /**
   * Final flush and snapshot (if we are the writer), then release the lock so another
   * instance that still has the room loaded takes over writing at its next renewal.
   */
  private unload(room: Room): Promise<void> {
    this.rooms.delete(room.name);
    const done = (async () => {
      await room.persistence?.close();
      await room.lease?.stop(true);
      await this.bridge?.detach(room);
      room.destroy();
    })().finally(() => this.unloading.delete(room.name));
    this.unloading.set(room.name, done);
    return done;
  }

  /** Flushes every loaded document (used during graceful shutdown). */
  async flushAll(): Promise<void> {
    await Promise.all([...this.rooms.values()].map((r) => r.persistence?.flush()));
  }

  /** Flushes, snapshots, releases locks and destroys everything. */
  async closeAll(): Promise<void> {
    for (const timer of this.unloadTimers.values()) clearTimeout(timer);
    this.unloadTimers.clear();
    await Promise.all([...this.loading.values()].map((p) => p.catch(() => undefined)));
    await Promise.all([...this.rooms.values()].map((room) => this.unload(room)));
    await Promise.all([...this.unloading.values()]);
  }

  /**
   * Simulates a crash (tests only): stops renewing locks without releasing them and drops
   * everything unflushed, as `kill -9` would.
   */
  async crash(): Promise<void> {
    for (const timer of this.unloadTimers.values()) clearTimeout(timer);
    this.unloadTimers.clear();
    for (const room of this.rooms.values()) {
      await room.lease?.stop(false);
      room.persistence?.setWriter(false);
      await this.bridge?.detach(room);
      room.destroy();
    }
    this.rooms.clear();
  }
}

function encodeDocUpdate(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MessageType.sync);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

export function encodeBroadcast(message: ServerBroadcast): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MessageType.broadcast);
  encoding.writeVarString(encoder, JSON.stringify(message));
  return encoding.toUint8Array(encoder);
}

function encodeAwarenessMessage(awareness: Awareness, clients: number[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MessageType.awareness);
  encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, clients));
  return encoding.toUint8Array(encoder);
}
