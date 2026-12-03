import { loadConfig } from "./config.js";
import { startSyncServer } from "./server.js";

const config = loadConfig();
const server = await startSyncServer(config);
console.log(`[sync ${config.instanceId}] listening on :${server.port}`);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[sync ${config.instanceId}] ${signal} received, shutting down`);
  await server.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
