import { randomUUID } from "node:crypto";

export type SyncConfig = {
  port: number;
  host: string;
  instanceId: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  const port = Number(env.SYNC_PORT ?? 4000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid SYNC_PORT: ${env.SYNC_PORT}`);
  }
  return {
    port,
    host: env.SYNC_HOST ?? "0.0.0.0",
    instanceId: env.SYNC_INSTANCE_ID ?? `sync-${randomUUID().slice(0, 8)}`,
  };
}
