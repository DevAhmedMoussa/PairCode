import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { CLOSE_CODES, MAX_MESSAGE_BYTES, TIMINGS } from "@paircode/protocol";
import type { Authorizer } from "./auth.js";
import type { Bus, LockService } from "./bus.js";
import { handleConnection } from "./connection.js";
import { startHeartbeat } from "./heartbeat.js";
import type { RoomLimits } from "./limits.js";
import { SyncMetrics } from "./metrics.js";
import type { DocStore, PersistenceOptions } from "./persistence.js";
import { RedisBridge } from "./redis-bridge.js";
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
  /** Pub/sub to other instances (Redis in production); null or absent = single instance. */
  bus?: Bus | null;
  /** Persistence locks; null or absent = this instance always writes. */
  locks?: LockService | null;
  lockTtlMs?: number;
  roomLimits?: Partial<RoomLimits>;
  /** Port for /metrics (separate from the public port); null or absent = not served. */
  metricsPort?: number | null;
  /**
   * WebSocket upgrades must carry one of these `Origin`s (the web app), so another site
   * can't open connections from a visitor's browser. null or absent = any origin.
   */
  allowedOrigins?: string[] | null;
};

export type SyncServer = {
  /** The bound port (useful when started with port 0 in tests). */
  readonly port: number;
  readonly metricsPort: number | null;
  readonly instanceId: string;
  readonly connections: () => number;
  readonly rooms: RoomManager;
  readonly metrics: SyncMetrics;
  close: () => Promise<void>;
  /** Tests only: dies like `kill -9` (no flush, no lock release, sockets dropped). */
  crash: () => Promise<void>;
};

/**
 * The sync server: authenticated Yjs sync + awareness over WebSocket, documents loaded
 * from and persisted to the DocStore, and rooms shared with other instances through the
 * Redis bridge.
 */
export async function startSyncServer(options: SyncServerOptions): Promise<SyncServer> {
  const sockets = new Set<WebSocket>();
  let rooms: RoomManager | null = null;
  const metrics = new SyncMetrics(options.instanceId, {
    connections: () => sockets.size,
    rooms: () => rooms?.count ?? 0,
    docBytes: () => rooms?.bytes ?? 0,
    locksHeld: () => rooms?.writers ?? 0,
  });
  const bridge = options.bus ? new RedisBridge(options.bus, options.instanceId, metrics) : null;
  rooms = new RoomManager({
    idleMs: options.roomIdleMs ?? TIMINGS.docUnloadIdleMs,
    store: options.store,
    persistence: {
      ...options.persistence,
      onFlush: (seconds) => {
        metrics.persistFlush.observe(seconds);
        options.persistence?.onFlush?.(seconds);
      },
    },
    bridge,
    locks: options.locks ?? null,
    instanceId: options.instanceId,
    lockTtlMs: options.lockTtlMs,
    room: {
      limits: options.roomLimits,
      onFanout: (source, seconds) => metrics.fanout.observe({ source }, seconds),
    },
  });
  const roomManager = rooms;
  let shuttingDown = false;

  const http: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(shuttingDown ? 503 : 200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: shuttingDown ? "shutting_down" : "ok",
          instanceId: options.instanceId,
          connections: sockets.size,
          rooms: roomManager.count,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  const allowed = options.allowedOrigins ? new Set(options.allowedOrigins) : null;
  const wss = new WebSocketServer({
    server: http,
    maxPayload: MAX_MESSAGE_BYTES,
    // Refused before the upgrade, with a plain HTTP 403: no socket, no room, no token check.
    verifyClient: allowed
      ? (info: { origin: string }) => allowed.has(info.origin)
      : undefined,
  });
  const stopHeartbeat = startHeartbeat(wss, options.heartbeatIntervalMs);
  const hooks = {
    onClose: (code: number) => metrics.closes.inc({ code: String(code) }),
    onAwarenessDropped: () => metrics.awarenessDropped.inc(),
  };

  wss.on("connection", (socket, req) => {
    if (shuttingDown) {
      socket.close(CLOSE_CODES.reconnect, "server shutting down");
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.terminate());
    handleConnection(socket, req, roomManager, options.authorize, hooks);
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port, options.host, () => {
      http.off("error", reject);
      resolve();
    });
  });
  const { port } = http.address() as AddressInfo;

  const metricsServer =
    options.metricsPort === undefined || options.metricsPort === null
      ? null
      : await metrics.serve(options.metricsPort, options.host);

  const stopListening = async () => {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve, reject) =>
      http.close((err) => (err ? reject(err) : resolve())),
    );
    await metricsServer?.close();
  };

  return {
    port,
    metricsPort: metricsServer?.port ?? null,
    instanceId: options.instanceId,
    connections: () => sockets.size,
    rooms: roomManager,
    metrics,
    /**
     * Graceful shutdown (spec): stop accepting connections, flush every document, close
     * sockets with the "reconnect" code so clients move to another instance at once, then
     * flush and snapshot whatever arrived in between and release the persistence locks,
     * so the instances that now host those rooms take over writing immediately.
     */
    async close() {
      shuttingDown = true;
      stopHeartbeat();
      await roomManager.flushAll();
      for (const socket of sockets) {
        socket.close(CLOSE_CODES.reconnect, "server shutting down");
      }
      await stopListening();
      await roomManager.closeAll();
      await bridge?.close();
    },
    async crash() {
      shuttingDown = true;
      stopHeartbeat();
      for (const socket of sockets) socket.terminate();
      await roomManager.crash();
      await stopListening();
    },
  };
}
