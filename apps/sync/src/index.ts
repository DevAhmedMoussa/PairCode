import { createPrismaClient } from "@paircode/db";
import { createAuthorizer } from "./auth.js";
import { loadConfig } from "./config.js";
import { PrismaAccessStore, PrismaDocStore } from "./prisma-stores.js";
import { startSyncServer } from "./server.js";

const config = loadConfig();
const db = createPrismaClient(config.databaseUrl);
const server = await startSyncServer({
  port: config.port,
  host: config.host,
  instanceId: config.instanceId,
  authorize: createAuthorizer(config.jwtSecret, new PrismaAccessStore(db)),
  store: new PrismaDocStore(db),
});
console.log(`[sync ${config.instanceId}] listening on :${server.port}`);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[sync ${config.instanceId}] ${signal} received, flushing and shutting down`);
  await server.close();
  await db.$disconnect();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
