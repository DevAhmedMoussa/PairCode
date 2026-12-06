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
  MessageType,
  SyncStep,
  TIMINGS,
  canEdit,
  type AwarenessUser,
  type Role,
} from "@paircode/protocol";
import { guardAwarenessUpdate } from "./awareness-guard.js";
import {
  DocPersistence,
  LOAD_ORIGIN,
  loadDoc,
  type DocStore,
  type PersistenceOptions,
} from "./persistence.js";
import { wouldChange } from "./viewer-guard.js";

/**
 * One authenticated connection, as the room sees it. In production it wraps a WebSocket;
 * in tests it can be a plain object. Keeping the room logic socket-free makes it easy to
 * test and explain.
 */
export interface Peer {
  send(message: Uint8Array): void;
  /** Identity from the verified token: used for awareness, never the client's own claim. */
  readonly user: AwarenessUser;
  /** Current role, read from Postgres when the connection joined. */
  readonly role: Role;
}

/** Malformed input: the connection is closed with 4400. */
export class ProtocolError extends Error {}
/** A viewer kept trying to edit: the connection is closed with 4003. */
export class ForbiddenError extends Error {}

/** Viewers whose edits we drop this many times are disconnected (spec: "repeated attempts"). */
export const MAX_VIEWER_VIOLATIONS = 3;

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };
type PeerState = { clientIds: Set<number>; violations: number };

/**
 * One collaborative document plus everyone connected to it.
 *
 * The server keeps its own replica of the Y.Doc. That replica is what lets a late joiner
 * catch up (the handshake diffs against it) and what gets persisted.
 */
export class Room {
  readonly awareness: Awareness;
  private readonly peers = new Map<Peer, PeerState>();

  constructor(
    readonly name: string,
    readonly doc: Y.Doc = new Y.Doc(),
    readonly persistence: DocPersistence | null = null,
  ) {
    this.awareness = new Awareness(doc);
    // The server is not a user: it has no cursor or presence of its own.
    this.awareness.setLocalState(null);

    // Fires for every change applied to the server's replica, whatever its source.
    // `origin` is the peer whose message caused it (we pass it to readSyncMessage),
    // so we can skip echoing the update back to its author.
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === LOAD_ORIGIN) return;
      this.persistence?.enqueue(update);
      const message = encodeDocUpdate(update);
      for (const peer of this.peers.keys()) {
        if (peer !== origin) peer.send(message);
      }
    });

    // Fires on every awareness update, including the 15 s keep-alive renewals clients send.
    this.awareness.on("update", ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
      const owned = this.peers.get(origin as Peer)?.clientIds;
      if (owned) {
        for (const id of [...added, ...updated]) {
          // A reconnecting tab may claim its id from its own stale socket: move ownership,
          // so closing the stale socket doesn't remove the live cursor.
          for (const other of this.peers.values()) other.clientIds.delete(id);
          owned.add(id);
        }
        for (const id of removed) owned.delete(id);
      }
      const changed = [...added, ...updated, ...removed];
      const message = encodeAwarenessMessage(this.awareness, changed);
      // Sent to everyone, *including* the sender: y-websocket clients reconnect if they hear
      // nothing for 30 s, and a lone user's own renewals echoed back keep the link alive.
      for (const peer of this.peers.keys()) peer.send(message);
    });
  }

  get size(): number {
    return this.peers.size;
  }

  /** Step 1 of the handshake: tell the new peer what we have and who is here. */
  join(peer: Peer): void {
    this.peers.set(peer, { clientIds: new Set(), violations: 0 });

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.sync);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    peer.send(encoding.toUint8Array(encoder));

    const clients = [...this.awareness.getStates().keys()];
    if (clients.length > 0) {
      peer.send(encodeAwarenessMessage(this.awareness, clients));
    }
  }

  /**
   * Handles one binary message from a peer. Throws ProtocolError on malformed input and
   * ForbiddenError when a viewer exceeds MAX_VIEWER_VIOLATIONS.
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
              const owner = this.ownerOf(clientId);
              // Another user's cursor is off limits; the same user on a new socket may take over.
              return owner !== undefined && owner !== peer && owner.user.id !== peer.user.id;
            },
          );
          if (guarded) applyAwarenessUpdate(this.awareness, guarded, peer);
          break;
        }
        case MessageType.queryAwareness:
          peer.send(encodeAwarenessMessage(this.awareness, [...this.awareness.getStates().keys()]));
          break;
        default:
          throw new ProtocolError(`unknown message type ${type}`);
      }
    } catch (err) {
      if (err instanceof ProtocolError || err instanceof ForbiddenError) throw err;
      throw new ProtocolError(`malformed message: ${(err as Error).message}`);
    }
  }

  private handleSync(peer: Peer, state: PeerState, decoder: decoding.Decoder): void {
    if (canEdit(peer.role)) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, MessageType.sync);
      // step1 -> writes a step2 reply; step2/update -> applies to this.doc with origin=peer.
      syncProtocol.readSyncMessage(decoder, reply, this.doc, peer);
      if (encoding.length(reply) > 1) peer.send(encoding.toUint8Array(reply));
      return;
    }

    // Viewer: answer their step 1 like anyone else's, but never apply what they send.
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
    const update = decoding.readVarUint8Array(decoder);
    if (!wouldChange(this.doc, update)) return; // a harmless handshake reply
    state.violations += 1;
    if (state.violations >= MAX_VIEWER_VIOLATIONS) {
      throw new ForbiddenError("viewer attempted to edit");
    }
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

  constructor(options: RoomManagerOptions = {}) {
    this.idleMs = options.idleMs ?? TIMINGS.docUnloadIdleMs;
    this.store = options.store ?? null;
    this.persistenceOptions = options.persistence ?? {};
  }

  get count(): number {
    return this.rooms.size;
  }

  get(name: string): Room | undefined {
    return this.rooms.get(name);
  }

  async join(name: string, peer: Peer): Promise<Room> {
    const room = await this.open(name);
    room.join(peer);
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
      const persistence = new DocPersistence(
        this.store,
        name,
        loaded.doc,
        loaded,
        this.persistenceOptions,
      );
      room = new Room(name, loaded.doc, persistence);
    } else {
      room = new Room(name);
    }
    this.rooms.set(name, room);
    return room;
  }

  leave(room: Room, peer: Peer): void {
    room.leave(peer);
    if (room.size > 0 || this.unloadTimers.has(room.name)) return;
    const timer = setTimeout(() => {
      this.unloadTimers.delete(room.name);
      if (room.size === 0 && this.rooms.get(room.name) === room) void this.unload(room);
    }, this.idleMs);
    timer.unref();
    this.unloadTimers.set(room.name, timer);
  }

  private unload(room: Room): Promise<void> {
    this.rooms.delete(room.name);
    const done = (async () => {
      await room.persistence?.close();
      room.destroy();
    })().finally(() => this.unloading.delete(room.name));
    this.unloading.set(room.name, done);
    return done;
  }

  /** Flushes every loaded document (used during graceful shutdown). */
  async flushAll(): Promise<void> {
    await Promise.all([...this.rooms.values()].map((r) => r.persistence?.flush()));
  }

  /** Flushes, snapshots and destroys everything. */
  async closeAll(): Promise<void> {
    for (const timer of this.unloadTimers.values()) clearTimeout(timer);
    this.unloadTimers.clear();
    await Promise.all([...this.loading.values()].map((p) => p.catch(() => undefined)));
    await Promise.all([...this.rooms.values()].map((room) => this.unload(room)));
    await Promise.all([...this.unloading.values()]);
  }
}

function encodeDocUpdate(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MessageType.sync);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

function encodeAwarenessMessage(awareness: Awareness, clients: number[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MessageType.awareness);
  encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, clients));
  return encoding.toUint8Array(encoder);
}
