import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { CLOSE_CODES, MAX_MESSAGE_BYTES, TIMINGS } from "@paircode/protocol";
import type { Authorizer } from "./auth.js";
import { handleConnection } from "./connection.js";
import { startHeartbeat } from "./heartbeat.js";
import type { DocStore, PersistenceOptions } from "./persistence.js";
import { RoomManager } from "./rooms.js";

export type SyncServerOptions = {
  port: number;
  host: string;
  instanceId: string;
  authorize: Authorizer;
  /** null = in-memory only (some tests). */
  store: DocStore | null;
  persistence?: PersistenceOptions;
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
 * The sync server: authenticated Yjs sync + awareness over WebSocket, documents loaded
 * from and persisted to the DocStore. The Redis bridge plugs in at Phase 4.
 */
export async function startSyncServer(options: SyncServerOptions): Promise<SyncServer> {
  const sockets = new Set<WebSocket>();
  const rooms = new RoomManager({
    idleMs: options.roomIdleMs ?? TIMINGS.docUnloadIdleMs,
    store: options.store,
    persistence: options.persistence,
  });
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
    handleConnection(socket, req, rooms, options.authorize);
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
    /**
     * Graceful shutdown (spec): stop accepting connections, flush every document, close
     * sockets with the "reconnect" code so clients move to another instance at once, then
     * flush and snapshot whatever arrived in between.
     */
    async close() {
      shuttingDown = true;
      stopHeartbeat();
      await rooms.flushAll();
      for (const socket of sockets) {
        socket.close(CLOSE_CODES.reconnect, "server shutting down");
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        http.close((err) => (err ? reject(err) : resolve())),
      );
      await rooms.closeAll();
    },
  };
}
