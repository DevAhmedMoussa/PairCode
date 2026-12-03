import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { CLOSE_CODES, MAX_MESSAGE_BYTES, TIMINGS } from "@paircode/protocol";
import type { SyncConfig } from "./config.js";
import { handleConnection } from "./connection.js";
import { startHeartbeat } from "./heartbeat.js";
import { RoomManager } from "./rooms.js";

export type SyncServerOptions = SyncConfig & {
  heartbeatIntervalMs?: number;
  roomIdleMs?: number;
};

export type SyncServer = {
  /** The bound port (useful when started with port 0 in tests). */
  readonly port: number;
  readonly connections: () => number;
  readonly rooms: RoomManager;
  close: () => Promise<void>;
};

/**
 * Phase 1 sync server: Yjs sync + awareness over WebSocket, rooms in memory only.
 * Auth (Phase 2), persistence (Phase 2) and the Redis bridge (Phase 4) plug in later.
 */
export async function startSyncServer(options: SyncServerOptions): Promise<SyncServer> {
  const sockets = new Set<WebSocket>();
  const rooms = new RoomManager(options.roomIdleMs ?? TIMINGS.docUnloadIdleMs);
  let shuttingDown = false;

  const http: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(shuttingDown ? 503 : 200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: shuttingDown ? "shutting_down" : "ok",
          instanceId: options.instanceId,
          connections: sockets.size,
          rooms: rooms.count,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES });
  const stopHeartbeat = startHeartbeat(wss, options.heartbeatIntervalMs);

  wss.on("connection", (socket, req) => {
    if (shuttingDown) {
      socket.close(CLOSE_CODES.reconnect, "server shutting down");
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.terminate());
    handleConnection(socket, req, rooms);
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port, options.host, () => {
      http.off("error", reject);
      resolve();
    });
  });

  const { port } = http.address() as AddressInfo;

  return {
    port,
    connections: () => sockets.size,
    rooms,
    async close() {
      shuttingDown = true;
      stopHeartbeat();
      // Tell clients to reconnect elsewhere (spec: graceful shutdown on deploy).
      for (const socket of sockets) {
        socket.close(CLOSE_CODES.reconnect, "server shutting down");
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        http.close((err) => (err ? reject(err) : resolve())),
      );
      rooms.destroyAll();
    },
  };
}
