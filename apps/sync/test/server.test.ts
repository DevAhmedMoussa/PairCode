import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { CLOSE_CODES } from "@paircode/protocol";
import { loadConfig } from "../src/config.js";
import { startTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

async function openSocket(e: TestEnv): Promise<WebSocket> {
  const room = e.room();
  const token = await e.token("u1");
  const ws = new WebSocket(`ws://127.0.0.1:${e.server.port}/${room}?token=${token}`);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
}

describe("sync server lifecycle", () => {
  it("reports health with its instance id", async () => {
    env = await startTestEnv();
    const res = await fetch(`http://127.0.0.1:${env.server.port}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      instanceId: "test",
      connections: 0,
      rooms: 0,
    });
  });

  it("returns 404 for unknown paths", async () => {
    env = await startTestEnv();
    expect((await fetch(`http://127.0.0.1:${env.server.port}/nope`)).status).toBe(404);
  });

  it("tracks WebSocket connections", async () => {
    env = await startTestEnv();
    const e = env;
    const ws = await openSocket(e);
    expect(e.server.connections()).toBe(1);
    ws.close();
    await expect.poll(() => e.server.connections()).toBe(0);
  });

  it("closes clients with the reconnect code on shutdown", async () => {
    env = await startTestEnv();
    const ws = await openSocket(env);
    const code = new Promise<number>((resolve) => ws.once("close", (c) => resolve(c)));
    await env.close();
    env = undefined;
    expect(await code).toBe(CLOSE_CODES.reconnect);
  });
});

describe("WebSocket Origin check", () => {
  async function attempt(e: TestEnv, origin?: string): Promise<"open" | number> {
    const ws = new WebSocket(
      `ws://127.0.0.1:${e.server.port}/${e.room()}?token=${await e.token("u1")}`,
      origin ? { origin } : {},
    );
    return new Promise((resolve) => {
      ws.once("open", () => {
        ws.close();
        resolve("open");
      });
      ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.once("error", () => undefined);
    });
  }

  it("accepts only the configured origins, before the upgrade", async () => {
    env = await startTestEnv({ allowedOrigins: ["https://paircode.example"] });
    expect(await attempt(env, "https://paircode.example")).toBe("open");
    expect(await attempt(env, "https://evil.example")).toBe(401);
    expect(await attempt(env)).toBe(401); // no Origin header (not a browser)
    expect(env.server.connections()).toBe(0);
  });

  it("accepts any origin when none are configured (local dev)", async () => {
    env = await startTestEnv();
    expect(await attempt(env, "http://localhost:3000")).toBe("open");
  });
});

describe("config", () => {
  const base = { SYNC_JWT_SECRET: "s".repeat(32), DATABASE_URL: "postgresql://x" };

  it("reads port and instance id from the environment", () => {
    expect(loadConfig({ ...base, SYNC_PORT: "4100", SYNC_INSTANCE_ID: "a" })).toMatchObject({
      port: 4100,
      instanceId: "a",
    });
  });

  it("falls back to the platform's PORT, with SYNC_PORT taking precedence", () => {
    expect(loadConfig({ ...base, PORT: "10000" }).port).toBe(10000);
    expect(loadConfig({ ...base, PORT: "10000", SYNC_PORT: "4100" }).port).toBe(4100);
    expect(loadConfig(base).port).toBe(4000);
  });

  it("parses allowed origins, normalised, and rejects non-URLs", () => {
    expect(loadConfig(base).allowedOrigins).toBeNull();
    expect(
      loadConfig({
        ...base,
        SYNC_ALLOWED_ORIGINS: "https://a.example/, http://localhost:3000",
      }).allowedOrigins,
    ).toEqual(["https://a.example", "http://localhost:3000"]);
    expect(() => loadConfig({ ...base, SYNC_ALLOWED_ORIGINS: "not a url" })).toThrow();
    expect(() => loadConfig({ ...base, SYNC_ALLOWED_ORIGINS: "ftp://a.example" })).toThrow();
  });

  it("rejects an invalid port, a short secret and a missing database", () => {
    expect(() => loadConfig({ ...base, SYNC_PORT: "abc" })).toThrow();
    expect(() => loadConfig({ ...base, SYNC_JWT_SECRET: "short" })).toThrow();
    expect(() => loadConfig({ SYNC_JWT_SECRET: base.SYNC_JWT_SECRET })).toThrow();
  });
});
