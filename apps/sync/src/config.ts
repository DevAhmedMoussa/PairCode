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
  /**
   * Browser origins allowed to open WebSockets (the web app's URL), from
   * SYNC_ALLOWED_ORIGINS (comma-separated). null = any origin (local dev and tests).
   */
  allowedOrigins: string[] | null;
};

/** "https://app.example.com/" -> "https://app.example.com"; throws on anything that isn't a URL. */
function normalizeOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`SYNC_ALLOWED_ORIGINS: not an http(s) origin: ${value}`);
  }
  return url.origin;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  // PORT: what hosting platforms (Render, Heroku-style) tell a web service to listen on.
  const rawPort = env.SYNC_PORT ?? env.PORT ?? "4000";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid SYNC_PORT/PORT: ${rawPort}`);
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
    allowedOrigins: env.SYNC_ALLOWED_ORIGINS
      ? env.SYNC_ALLOWED_ORIGINS.split(",")
          .map((o) => o.trim())
          .filter(Boolean)
          .map(normalizeOrigin)
      : null,
  };
}
