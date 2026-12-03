import type { IncomingMessage } from "node:http";
import type { RawData, WebSocket } from "ws";
import { CLOSE_CODES, parseRoom } from "@paircode/protocol";
import { ProtocolError, type Peer, type RoomManager } from "./rooms.js";

/** The room name is the URL path, as y-websocket sends it: ws://host/file:demo */
export function roomNameFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  let name: string;
  try {
    name = decodeURIComponent(new URL(url, "http://localhost").pathname.slice(1));
  } catch {
    return null;
  }
  return parseRoom(name) ? name : null;
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}

/** Wires one WebSocket to its room. */
export function handleConnection(
  socket: WebSocket,
  req: IncomingMessage,
  rooms: RoomManager,
): void {
  const roomName = roomNameFromUrl(req.url);
  if (!roomName) {
    socket.close(CLOSE_CODES.badRequest, "invalid room name");
    return;
  }

  const peer: Peer = {
    send(message) {
      if (socket.readyState === socket.OPEN) socket.send(message);
    },
  };

  const room = rooms.join(roomName, peer);

  socket.on("message", (data, isBinary) => {
    if (!isBinary) {
      socket.close(CLOSE_CODES.badRequest, "binary messages only");
      return;
    }
    try {
      room.handleMessage(peer, toBytes(data));
    } catch (err) {
      if (!(err instanceof ProtocolError)) throw err;
      socket.close(CLOSE_CODES.badRequest, "malformed message");
    }
  });

  socket.once("close", () => rooms.leave(room, peer));
}
