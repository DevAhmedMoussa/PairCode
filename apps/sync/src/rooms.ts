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
import { MessageType, TIMINGS } from "@paircode/protocol";

/**
 * Anything we can send bytes to. In production it wraps a WebSocket; in tests it can be
 * a plain object. Keeping the room logic socket-free makes it easy to test and explain.
 */
export interface Peer {
  send(message: Uint8Array): void;
}

export class ProtocolError extends Error {}

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };

/**
 * One collaborative document plus everyone connected to it.
 *
 * The server keeps its own replica of the Y.Doc. That replica is what lets a late joiner
 * catch up (the handshake diffs against it) and, from Phase 2, what gets persisted.
 */
export class Room {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  /** Each peer -> the Yjs client IDs whose awareness that peer controls. */
  private readonly peers = new Map<Peer, Set<number>>();

  constructor(readonly name: string) {
    // The server is not a user: it has no cursor or presence of its own.
    this.awareness.setLocalState(null);

    // Fires for every change applied to the server's replica, whatever its source.
    // `origin` is the peer whose message caused it (we pass it to readSyncMessage),
    // so we can skip echoing the update back to its author.
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      const message = encodeDocUpdate(update);
      for (const peer of this.peers.keys()) {
        if (peer !== origin) peer.send(message);
      }
    });

    // Fires on every awareness update, including the 15 s keep-alive renewals clients send.
    this.awareness.on("update", ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
      const owned = this.peers.get(origin as Peer);
      if (owned) {
        for (const id of added) owned.add(id);
        for (const id of updated) owned.add(id);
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
    this.peers.set(peer, new Set());

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.sync);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    peer.send(encoding.toUint8Array(encoder));

    const clients = [...this.awareness.getStates().keys()];
    if (clients.length > 0) {
      peer.send(encodeAwarenessMessage(this.awareness, clients));
    }
  }

  /** Handles one binary message from a peer. Throws ProtocolError on malformed input. */
  handleMessage(peer: Peer, data: Uint8Array): void {
    if (!this.peers.has(peer)) throw new ProtocolError("peer has not joined this room");
    try {
      const decoder = decoding.createDecoder(data);
      const type = decoding.readVarUint(decoder);
      switch (type) {
        case MessageType.sync: {
          const reply = encoding.createEncoder();
          encoding.writeVarUint(reply, MessageType.sync);
          // step1 -> writes a step2 reply; step2/update -> applies to this.doc with origin=peer.
          // Phase 2 adds the viewer check here: drop step2/update from viewers.
          syncProtocol.readSyncMessage(decoder, reply, this.doc, peer);
          if (encoding.length(reply) > 1) peer.send(encoding.toUint8Array(reply));
          break;
        }
        case MessageType.awareness:
          applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), peer);
          break;
        case MessageType.queryAwareness:
          peer.send(encodeAwarenessMessage(this.awareness, [...this.awareness.getStates().keys()]));
          break;
        default:
          throw new ProtocolError(`unknown message type ${type}`);
      }
    } catch (err) {
      if (err instanceof ProtocolError) throw err;
      throw new ProtocolError(`malformed message: ${(err as Error).message}`);
    }
  }

  /** Removes the peer and broadcasts the removal of its cursors so no ghosts remain. */
  leave(peer: Peer): void {
    const owned = this.peers.get(peer);
    if (!owned) return;
    this.peers.delete(peer);
    if (owned.size > 0) removeAwarenessStates(this.awareness, [...owned], null);
  }

  destroy(): void {
    this.awareness.destroy();
    this.doc.destroy();
  }
}

/**
 * Creates rooms on first join and unloads them after they have been empty for `idleMs`
 * (spec: 60 s). Phase 1 is in-memory only, so an unloaded room's content lives on only in
 * the clients, which push it back through the handshake when they reconnect.
 */
export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly unloadTimers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly idleMs: number = TIMINGS.docUnloadIdleMs) {}

  get count(): number {
    return this.rooms.size;
  }

  get(name: string): Room | undefined {
    return this.rooms.get(name);
  }

  join(name: string, peer: Peer): Room {
    const timer = this.unloadTimers.get(name);
    if (timer) {
      clearTimeout(timer);
      this.unloadTimers.delete(name);
    }
    let room = this.rooms.get(name);
    if (!room) {
      room = new Room(name);
      this.rooms.set(name, room);
    }
    room.join(peer);
    return room;
  }

  leave(room: Room, peer: Peer): void {
    room.leave(peer);
    if (room.size > 0 || this.unloadTimers.has(room.name)) return;
    const timer = setTimeout(() => {
      this.unloadTimers.delete(room.name);
      if (room.size === 0 && this.rooms.get(room.name) === room) {
        this.rooms.delete(room.name);
        room.destroy();
      }
    }, this.idleMs);
    timer.unref();
    this.unloadTimers.set(room.name, timer);
  }

  destroyAll(): void {
    for (const timer of this.unloadTimers.values()) clearTimeout(timer);
    this.unloadTimers.clear();
    for (const room of this.rooms.values()) room.destroy();
    this.rooms.clear();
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
