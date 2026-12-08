import type { AwarenessUser } from "./awareness.js";
import { isValidId } from "./rooms.js";

/**
 * Wire format (the standard y-websocket protocol, so stock Yjs clients work):
 *   every WebSocket binary message = varUint(messageType) + payload
 *
 *   MessageType.sync       payload = varUint(SyncStep) + varUint8Array(data)
 *     SyncStep.step1  data = sender's state vector ("here is what I have")
 *     SyncStep.step2  data = update with everything the receiver lacks
 *     SyncStep.update data = an incremental document update
 *   MessageType.awareness  payload = varUint8Array(awareness update)
 *   MessageType.queryAwareness  no payload; reply with all awareness states
 *   MessageType.broadcast  payload = varString(JSON): a stateless room message (ours, not
 *     part of y-websocket). Client -> server: ClientBroadcast. Server -> clients:
 *     ServerBroadcast, with the sender's identity stamped by the server.
 */
export const MessageType = {
  sync: 0,
  awareness: 1,
  auth: 2,
  queryAwareness: 3,
  broadcast: 4,
} as const;
export type MessageType = (typeof MessageType)[keyof typeof MessageType];

export const SyncStep = {
  step1: 0,
  step2: 1,
  update: 2,
} as const;
export type SyncStep = (typeof SyncStep)[keyof typeof SyncStep];

/**
 * Room broadcasts: stateless events relayed to everyone else in the room.
 *   summon   "Bring everyone here": ask everyone to follow the sender.
 *   refresh  "something you show changed, re-fetch it": comments on a file, or the chat.
 *            Carries no content, only a pointer; the data itself is read over REST, where
 *            permissions are checked. A lost refresh only delays an update (clients also
 *            re-fetch when they reconnect).
 */
export type ClientBroadcast =
  | { kind: "summon" }
  | { kind: "refresh"; topic: "comments"; fileId: string }
  | { kind: "refresh"; topic: "chat" };

export type ServerBroadcast = ClientBroadcast & { from: AwarenessUser; at: number };

/** Validates a client's broadcast payload; anything else is a protocol error. */
export function parseClientBroadcast(json: string): ClientBroadcast | null {
  if (json.length > 1024) return null;
  try {
    return readBroadcast(JSON.parse(json));
  } catch {
    return null;
  }
}

function readBroadcast(value: unknown): ClientBroadcast | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.kind === "summon") return { kind: "summon" };
  if (v.kind === "refresh" && v.topic === "chat") return { kind: "refresh", topic: "chat" };
  if (
    v.kind === "refresh" &&
    v.topic === "comments" &&
    typeof v.fileId === "string" &&
    isValidId(v.fileId)
  ) {
    return { kind: "refresh", topic: "comments", fileId: v.fileId };
  }
  return null;
}

/** Client-side check of what the server relays (it is still network input). */
export function parseServerBroadcast(json: string): ServerBroadcast | null {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const message = readBroadcast(v);
    const from = v.from as Record<string, unknown> | undefined;
    if (
      message &&
      typeof v.at === "number" &&
      from &&
      typeof from.id === "string" &&
      typeof from.name === "string" &&
      typeof from.color === "string"
    ) {
      return {
        ...message,
        at: v.at,
        from: {
          id: from.id,
          name: from.name,
          color: from.color,
          avatarUrl: typeof from.avatarUrl === "string" ? from.avatarUrl : "",
        },
      };
    }
  } catch {
    // fall through
  }
  return null;
}
