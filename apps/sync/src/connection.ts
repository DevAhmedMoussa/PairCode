import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { RawData, WebSocket } from "ws";
import { CLOSE_CODES, parseRoom } from "@paircode/protocol";
import type { Authorizer } from "./auth.js";
import { CloseError, backpressure } from "./limits.js";
import type { Peer, Room, RoomManager } from "./rooms.js";

/** Hooks for metrics; all optional. */
export type ConnectionHooks = {
  onClose?: (code: number) => void;
  onAwarenessDropped?: () => void;
};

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
  hooks: ConnectionHooks = {},
): void {
  const close = (code: number, reason: string) => {
    hooks.onClose?.(code);
    socket.close(code, reason);
  };

  const { roomName, token } = parseConnectionUrl(req.url);
  if (!roomName) {
    close(CLOSE_CODES.badRequest, "invalid room name");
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
      // 4400 malformed, 4003 viewer editing, 4008 rate limited, 4009 document too large.
      // The reason is generic on purpose: details stay in the server's logs.
      if (err instanceof CloseError) close(err.code, closeReason(err.code));
      else throw err;
    }
  };

  socket.on("message", (data, isBinary) => {
    if (!isBinary) {
      close(CLOSE_CODES.badRequest, "binary messages only");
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
      close(auth.code, auth.reason);
      return;
    }
    // Write coalescing: the first frame sent to this socket in an event-loop pass corks the
    // TCP socket and the frames that follow in the same pass join it; setImmediate (end of
    // the pass) uncorks, so they leave in one syscall. Under load many updates for a room
    // arrive in one pass, which is exactly when this saves work; when idle a frame waits
    // for nothing (the pass ends immediately). Sending is a syscall per frame otherwise,
    // and that was most of the server's CPU in the load test.
    const tcp = (socket as unknown as { _socket?: Socket })._socket;
    let corked = false;
    const batchWrites = () => {
      if (corked || !tcp) return;
      corked = true;
      tcp.cork();
      setImmediate(() => {
        corked = false;
        tcp.uncork();
      });
    };
    const peer: Peer = {
      user: auth.user,
      role: auth.role,
      send(message, ephemeral = false) {
        if (socket.readyState !== socket.OPEN) return;
        // Backpressure (spec): a slow reader first loses awareness, which is ephemeral and
        // superseded by the next state anyway; past 8 MB it is dropped and will catch up
        // with a fresh handshake on reconnect. Document updates are never skipped.
        switch (backpressure(socket.bufferedAmount, ephemeral)) {
          case "send":
            batchWrites();
            socket.send(message);
            break;
          case "drop":
            hooks.onAwarenessDropped?.();
            break;
          case "close":
            hooks.onClose?.(1013);
            socket.terminate();
            break;
        }
      },
    };
    let room: Room;
    try {
      room = await rooms.join(roomName, peer);
    } catch (err) {
      if (!(err instanceof CloseError)) throw err;
      if (!closed) close(err.code, closeReason(err.code));
      return;
    }
    if (closed) {
      rooms.leave(room, peer);
      return;
    }
    ready = { room, peer };
    for (const bytes of queue.splice(0)) handle(bytes);
  })().catch((err: unknown) => {
    console.error(`[sync] failed to open ${roomName}`, err);
    if (!closed) close(1011, "internal error");
  });
}

function closeReason(code: number): string {
  switch (code) {
    case CLOSE_CODES.forbidden:
      return "viewers cannot edit";
    case CLOSE_CODES.rateLimited:
      return "too many updates";
    case CLOSE_CODES.tooLarge:
      return "document too large";
    case CLOSE_CODES.roomFull:
      return "room is full";
    default:
      return "malformed message";
  }
}
