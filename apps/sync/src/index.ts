import { createPrismaClient } from "@paircode/db";
import { createAuthorizer } from "./auth.js";
import { RedisBus, RedisLocks } from "./bus.js";
import { loadConfig } from "./config.js";
import { PrismaAccessStore, PrismaDocStore } from "./prisma-stores.js";
import { startSyncServer } from "./server.js";

const config = loadConfig();
const db = createPrismaClient(config.databaseUrl);
const bus = config.redisUrl ? new RedisBus(config.redisUrl) : null;
const server = await startSyncServer({
  port: config.port,
  host: config.host,
  instanceId: config.instanceId,
  authorize: createAuthorizer(config.jwtSecret, new PrismaAccessStore(db)),
  store: new PrismaDocStore(db),
  bus,
  locks: bus ? new RedisLocks(bus.commands) : null,
  metricsPort: config.metricsPort,
  allowedOrigins: config.allowedOrigins,
});
console.log(
  `[sync ${config.instanceId}] listening on :${server.port}` +
    (server.metricsPort !== null ? `, metrics on :${server.metricsPort}` : "") +
    (bus ? ", Redis bridge on" : ", single instance (no REDIS_URL)") +
    (config.allowedOrigins ? `, origins: ${config.allowedOrigins.join(" ")}` : ", any origin"),
);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[sync ${config.instanceId}] ${signal} received, flushing and shutting down`);
  await server.close();
  await bus?.close();
  await db.$disconnect();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
// Windows has no SIGTERM: a parent process (the load test) asks over IPC instead.
process.on("message", (message) => {
  if (message === "shutdown") void shutdown("shutdown message");
});
