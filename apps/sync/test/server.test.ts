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

describe("config", () => {
  const base = { SYNC_JWT_SECRET: "s".repeat(32), DATABASE_URL: "postgresql://x" };

  it("reads port and instance id from the environment", () => {
    expect(loadConfig({ ...base, SYNC_PORT: "4100", SYNC_INSTANCE_ID: "a" })).toMatchObject({
      port: 4100,
      instanceId: "a",
    });
  });

  it("rejects an invalid port, a short secret and a missing database", () => {
    expect(() => loadConfig({ ...base, SYNC_PORT: "abc" })).toThrow();
    expect(() => loadConfig({ ...base, SYNC_JWT_SECRET: "short" })).toThrow();
    expect(() => loadConfig({ SYNC_JWT_SECRET: base.SYNC_JWT_SECRET })).toThrow();
  });
});
