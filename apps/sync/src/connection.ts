import type { IncomingMessage } from "node:http";
import type { RawData, WebSocket } from "ws";
import { CLOSE_CODES, parseRoom } from "@paircode/protocol";
import type { Authorizer } from "./auth.js";
import { ForbiddenError, ProtocolError, type Peer, type Room, type RoomManager } from "./rooms.js";

/** y-websocket puts the room in the path and our params in the query: /file:abc?token=... */
export function parseConnectionUrl(url: string | undefined): {
  roomName: string | null;
  token: string | null;
} {
  if (!url) return { roomName: null, token: null };
  let parsed: URL;
  let name: string;
  try {
    parsed = new URL(url, "http://localhost");
    name = decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    return { roomName: null, token: null };
  }
  return {
    roomName: parseRoom(name) ? name : null,
    token: parsed.searchParams.get("token"),
  };
}

/** Kept for existing callers/tests: just the room name. */
export function roomNameFromUrl(url: string | undefined): string | null {
  return parseConnectionUrl(url).roomName;
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}

/**
 * Wires one WebSocket to its room:
 *   parse URL -> authorise (token + Postgres) -> load/join room -> handle messages.
 *
 * The client starts sending (its step 1 and awareness) as soon as the socket opens, while
 * we are still checking the token and loading the document. Those messages are queued and
 * replayed in order once the room is ready, so nothing from the handshake is lost.
 */
export function handleConnection(
  socket: WebSocket,
  req: IncomingMessage,
  rooms: RoomManager,
  authorize: Authorizer,
): void {
  const { roomName, token } = parseConnectionUrl(req.url);
  if (!roomName) {
    socket.close(CLOSE_CODES.badRequest, "invalid room name");
    return;
  }

  const queue: Uint8Array[] = [];
  let ready: { room: Room; peer: Peer } | null = null;
  let closed = false;

  const handle = (bytes: Uint8Array) => {
    if (!ready) {
      queue.push(bytes);
      return;
    }
    try {
      ready.room.handleMessage(ready.peer, bytes);
    } catch (err) {
      if (err instanceof ForbiddenError) socket.close(CLOSE_CODES.forbidden, "viewers cannot edit");
      else if (err instanceof ProtocolError)
        socket.close(CLOSE_CODES.badRequest, "malformed message");
      else throw err;
    }
  };

  socket.on("message", (data, isBinary) => {
    if (!isBinary) {
      socket.close(CLOSE_CODES.badRequest, "binary messages only");
      return;
    }
    handle(toBytes(data));
  });

  socket.once("close", () => {
    closed = true;
    if (ready) rooms.leave(ready.room, ready.peer);
  });

  void (async () => {
    const auth = await authorize(roomName, token);
    if (closed) return;
    if (!auth.ok) {
      socket.close(auth.code, auth.reason);
      return;
    }
    const peer: Peer = {
      user: auth.user,
      role: auth.role,
      send(message) {
        if (socket.readyState === socket.OPEN) socket.send(message);
      },
    };
    const room = await rooms.join(roomName, peer);
    if (closed) {
      rooms.leave(room, peer);
      return;
    }
    ready = { room, peer };
    for (const bytes of queue.splice(0)) handle(bytes);
  })().catch((err: unknown) => {
    console.error(`[sync] failed to open ${roomName}`, err);
    if (!closed) socket.close(1011, "internal error");
  });
}
