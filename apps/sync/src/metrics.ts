import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from "prom-client";

/**
 * Prometheus metrics (spec "Metrics to export"). One registry per server instance, so tests
 * can run several instances in one process without their numbers mixing.
 *
 * `e2e_latency_seconds` is measured by the load-test clients, not here: only a receiver can
 * time an update's arrival. The load driver reports it alongside these.
 */
export class SyncMetrics {
  readonly registry = new Registry();

  readonly connections: Gauge;
  readonly roomsLoaded: Gauge;
  readonly docsBytes: Gauge;
  /** Receive (or arrival from Redis) to the last local send. */
  readonly fanout: Histogram<"source">;
  readonly persistFlush: Histogram;
  readonly redisPublishErrors: Counter;
  readonly redisMessages: Counter<"channel">;
  readonly closes: Counter<"code">;
  readonly awarenessDropped: Counter;
  readonly persistLocksHeld: Gauge;

  constructor(
    readonly instanceId: string,
    sources: {
      connections: () => number;
      rooms: () => number;
      docBytes: () => number;
      locksHeld: () => number;
    },
  ) {
    this.registry.setDefaultLabels({ instance_id: instanceId });
    collectDefaultMetrics({ register: this.registry });

    const registers = [this.registry];
    this.connections = new Gauge({
      name: "ws_connections",
      help: "Open WebSocket connections",
      registers,
      collect() {
        this.set(sources.connections());
      },
    });
    this.roomsLoaded = new Gauge({
      name: "rooms_loaded",
      help: "Documents loaded in memory",
      registers,
      collect() {
        this.set(sources.rooms());
      },
    });
    this.docsBytes = new Gauge({
      name: "docs_in_memory_bytes",
      help: "Encoded size of loaded documents (upper bound)",
      registers,
      collect() {
        this.set(sources.docBytes());
      },
    });
    this.persistLocksHeld = new Gauge({
      name: "persist_locks_held",
      help: "Documents this instance writes to Postgres (holds persist:{doc})",
      registers,
      collect() {
        this.set(sources.locksHeld());
      },
    });
    this.fanout = new Histogram({
      name: "update_fanout_seconds",
      help: "From receiving an update to the last local send",
      labelNames: ["source"],
      // Sub-millisecond resolution: the budget for this stage is 5 ms.
      buckets: [0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1],
      registers,
    });
    this.persistFlush = new Histogram({
      name: "persist_flush_seconds",
      help: "Duration of one buffered write to the update log",
      buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
      registers,
    });
    this.redisPublishErrors = new Counter({
      name: "redis_publish_errors_total",
      help: "Failed publications to Redis",
      registers,
    });
    this.redisMessages = new Counter({
      name: "redis_messages_received_total",
      help: "Messages received from other instances",
      labelNames: ["channel"],
      registers,
    });
    this.closes = new Counter({
      name: "ws_closes_total",
      help: "Connections closed by the server, by close code",
      labelNames: ["code"],
      registers,
    });
    this.awarenessDropped = new Counter({
      name: "awareness_dropped_total",
      help: "Awareness messages dropped because a socket's send buffer was over 1 MB",
      registers,
    });
  }

  /** Serves /metrics on its own port, so it is never exposed through the public proxy. */
  async serve(port: number, host: string): Promise<{ port: number; close: () => Promise<void> }> {
    const http: Server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/metrics") {
        void this.registry.metrics().then(
          (body) => {
            res.writeHead(200, { "content-type": this.registry.contentType });
            res.end(body);
          },
          (err: unknown) => {
            res.writeHead(500).end(String(err));
          },
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(port, host, () => resolve());
    });
    return {
      port: (http.address() as AddressInfo).port,
      close: () => new Promise<void>((resolve) => http.close(() => resolve())),
    };
  }
}
