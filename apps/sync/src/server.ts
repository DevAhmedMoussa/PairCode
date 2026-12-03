import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { CLOSE_CODES } from "@paircode/protocol";
import type { SyncConfig } from "./config.js";

/**
 * Phase 0: an empty sync server. It serves /healthz and accepts WebSocket
 * connections but does not speak the Yjs protocol yet (that is Phase 1).
 */
export type SyncServer = {
  /** The bound port (useful when started with port 0 in tests). */
  readonly port: number;
  readonly connections: () => number;
  close: () => Promise<void>;
};

export async function startSyncServer(config: SyncConfig): Promise<SyncServer> {
  const sockets = new Set<WebSocket>();
  let shuttingDown = false;

  const http: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      const status = shuttingDown ? 503 : 200;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: shuttingDown ? "shutting_down" : "ok",
          instanceId: config.instanceId,
          connections: sockets.size,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ server: http });

  wss.on("connection", (socket) => {
    if (shuttingDown) {
      socket.close(CLOSE_CODES.reconnect, "server shutting down");
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(config.port, config.host, () => {
      http.off("error", reject);
      resolve();
    });
  });

  const { port } = http.address() as AddressInfo;

  return {
    port,
    connections: () => sockets.size,
    async close() {
      shuttingDown = true;
      // Tell clients to reconnect elsewhere (spec: graceful shutdown on deploy).
      for (const socket of sockets) {
        socket.close(CLOSE_CODES.reconnect, "server shutting down");
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        http.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}
