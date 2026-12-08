import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { parseServerBroadcast, type ServerBroadcast } from "@paircode/protocol";
import type { Bus } from "./bus.js";
import type { SyncMetrics } from "./metrics.js";
import type { Room, RoomLink } from "./rooms.js";

/**
 * Connects the same room across sync instances (spec "Horizontal scaling"):
 *
 *   doc:{docName}  document updates, plus the catch-up handshake between instances
 *   aw:{docName}   awareness updates and room broadcasts ("Bring everyone here")
 *
 * Every message starts with the publishing instance's id; an instance ignores its own
 * messages (Redis delivers them back to their publisher too).
 *
 * Catch-up: Redis pub/sub is fire-and-forget, so a message published while an instance
 * was loading the room, or while its Redis connection was down, is simply gone. When an
 * instance attaches a room (and after every Redis reconnect) it publishes `hello` with its
 * state vector, the same idea as sync step 1. Every other instance answers with the
 * updates it has that the sender lacks (step 2) and its own state vector, so the sender
 * can send back what *they* lack. After that, both replicas hold the same document.
 */
const Kind = { update: 0, hello: 1, awareness: 2, broadcast: 3 } as const;

export class RedisBridge {
  private readonly attached = new Map<string, Room>();

  constructor(
    private readonly bus: Bus,
    readonly instanceId: string,
    private readonly metrics: SyncMetrics | null = null,
  ) {
    bus.onMessage((channel, message) => this.receive(channel, message));
    bus.onReconnect(() => {
      for (const room of this.attached.values()) this.hello(room, true);
    });
  }

  /** Subscribes the room's channels, then asks the other instances for what we missed. */
  async attach(room: Room): Promise<void> {
    this.attached.set(room.name, room);
    room.link = {
      publishUpdate: (update) =>
        this.publish(docChannel(room.name), Kind.update, (e) =>
          encoding.writeVarUint8Array(e, update),
        ),
      publishAwareness: (update) =>
        this.publish(awChannel(room.name), Kind.awareness, (e) =>
          encoding.writeVarUint8Array(e, update),
        ),
      publishBroadcast: (message) =>
        this.publish(awChannel(room.name), Kind.broadcast, (e) =>
          encoding.writeVarString(e, JSON.stringify(message)),
        ),
    } satisfies RoomLink;
    await Promise.all([
      this.bus.subscribe(docChannel(room.name)),
      this.bus.subscribe(awChannel(room.name)),
    ]);
    if (this.attached.get(room.name) === room) this.hello(room, true);
  }

  async detach(room: Room): Promise<void> {
    if (this.attached.get(room.name) !== room) return;
    this.attached.delete(room.name);
    room.link = null;
    await Promise.all([
      this.bus.unsubscribe(docChannel(room.name)),
      this.bus.unsubscribe(awChannel(room.name)),
    ]).catch(() => undefined);
  }

  get rooms(): number {
    return this.attached.size;
  }

  private hello(room: Room, wantReply: boolean): void {
    this.publish(docChannel(room.name), Kind.hello, (e) => {
      encoding.writeVarUint8Array(e, Y.encodeStateVector(room.doc));
      encoding.writeVarUint(e, wantReply ? 1 : 0);
    });
  }

  private publish(channel: string, kind: number, write: (e: encoding.Encoder) => void): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, this.instanceId);
    encoding.writeVarUint(encoder, kind);
    write(encoder);
    this.bus.publish(channel, encoding.toUint8Array(encoder)).catch((err: unknown) => {
      this.metrics?.redisPublishErrors.inc();
      console.error(`[bridge] publish to ${channel} failed:`, (err as Error).message);
    });
  }

  private receive(channel: string, message: Uint8Array): void {
    const name = roomOf(channel);
    const room = name ? this.attached.get(name) : undefined;
    if (!room) return;
    try {
      const decoder = decoding.createDecoder(message);
      if (decoding.readVarString(decoder) === this.instanceId) return;
      this.metrics?.redisMessages.inc({ channel: channel.startsWith("doc:") ? "doc" : "aw" });
      const kind = decoding.readVarUint(decoder);
      switch (kind) {
        case Kind.update:
          room.applyRemoteUpdate(decoding.readVarUint8Array(decoder));
          break;
        case Kind.hello: {
          const theirs = decoding.readVarUint8Array(decoder);
          const wantReply = decoding.readVarUint(decoder) === 1;
          const missing = Y.encodeStateAsUpdate(room.doc, theirs);
          if (!isEmptyUpdate(missing)) {
            this.publish(docChannel(room.name), Kind.update, (e) =>
              encoding.writeVarUint8Array(e, missing),
            );
          }
          if (wantReply) {
            this.hello(room, false);
            // A newcomer also needs to know who is connected here.
            const awareness = room.localAwarenessUpdate();
            if (awareness) room.link?.publishAwareness(awareness);
          }
          break;
        }
        case Kind.awareness:
          room.applyRemoteAwareness(decoding.readVarUint8Array(decoder));
          break;
        case Kind.broadcast: {
          const parsed: ServerBroadcast | null = parseServerBroadcast(
            decoding.readVarString(decoder),
          );
          if (parsed) room.applyRemoteBroadcast(parsed);
          break;
        }
        default:
          break; // From a newer instance during a rolling deploy: ignore.
      }
    } catch (err) {
      console.error(`[bridge] bad message on ${channel}:`, (err as Error).message);
    }
  }

  async close(): Promise<void> {
    for (const room of [...this.attached.values()]) await this.detach(room);
  }
}

export const docChannel = (docName: string): string => `doc:${docName}`;
export const awChannel = (docName: string): string => `aw:${docName}`;

function roomOf(channel: string): string | null {
  if (channel.startsWith("doc:")) return channel.slice(4);
  if (channel.startsWith("aw:")) return channel.slice(3);
  return null;
}

/** An update with no structs and an empty delete set (what diffing equal docs yields). */
function isEmptyUpdate(update: Uint8Array): boolean {
  return update.length === 2 && update[0] === 0 && update[1] === 0;
}
