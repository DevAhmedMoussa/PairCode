import { randomUUID } from "node:crypto";

export type SyncConfig = {
  port: number;
  host: string;
  instanceId: string;
  /** Shared with the web app; verifies WebSocket tokens. */
  jwtSecret: string;
  databaseUrl: string;
  /** Unset = a single instance: no bridge, no persistence locks. */
  redisUrl: string | null;
  /** Prometheus /metrics port; null when SYNC_METRICS_PORT is "off". */
  metricsPort: number | null;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  const port = Number(env.SYNC_PORT ?? 4000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid SYNC_PORT: ${env.SYNC_PORT}`);
  }
  const jwtSecret = env.SYNC_JWT_SECRET ?? "";
  if (jwtSecret.length < 32) {
    throw new Error("SYNC_JWT_SECRET must be set and at least 32 characters");
  }
  const databaseUrl = env.DATABASE_URL ?? "";
  if (!databaseUrl) throw new Error("DATABASE_URL must be set");
  const metricsRaw = env.SYNC_METRICS_PORT ?? "9464";
  const metricsPort = metricsRaw === "off" ? null : Number(metricsRaw);
  if (
    metricsPort !== null &&
    (!Number.isInteger(metricsPort) || metricsPort < 0 || metricsPort > 65535)
  ) {
    throw new Error(`Invalid SYNC_METRICS_PORT: ${metricsRaw}`);
  }
  return {
    port,
    host: env.SYNC_HOST ?? "0.0.0.0",
    instanceId: env.SYNC_INSTANCE_ID ?? `sync-${randomUUID().slice(0, 8)}`,
    jwtSecret,
    databaseUrl,
    redisUrl: env.REDIS_URL || null,
    metricsPort,
  };
}
