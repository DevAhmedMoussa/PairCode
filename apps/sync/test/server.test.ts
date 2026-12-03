import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { CLOSE_CODES } from "@paircode/protocol";
import { loadConfig } from "../src/config.js";
import { startSyncServer, type SyncServer } from "../src/server.js";

let server: SyncServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(): Promise<SyncServer> {
  server = await startSyncServer({ port: 0, host: "127.0.0.1", instanceId: "test-1" });
  return server;
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
}

describe("sync server (Phase 0)", () => {
  it("reports health with its instance id", async () => {
    const s = await start();
    const res = await fetch(`http://127.0.0.1:${s.port}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      instanceId: "test-1",
      connections: 0,
      rooms: 0,
    });
  });

  it("returns 404 for unknown paths", async () => {
    const s = await start();
    const res = await fetch(`http://127.0.0.1:${s.port}/nope`);
    expect(res.status).toBe(404);
  });

  it("accepts and tracks WebSocket connections", async () => {
    const s = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/file:t1`);
    await waitForOpen(ws);
    expect(s.connections()).toBe(1);
    const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
    ws.close();
    await closed;
    await expect.poll(() => s.connections()).toBe(0);
  });

  it("closes clients with the reconnect code on shutdown", async () => {
    const s = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/file:t1`);
    await waitForOpen(ws);
    const code = new Promise<number>((resolve) => ws.once("close", (c) => resolve(c)));
    await s.close();
    server = undefined;
    expect(await code).toBe(CLOSE_CODES.reconnect);
  });
});

describe("config", () => {
  it("reads port and instance id from the environment", () => {
    expect(loadConfig({ SYNC_PORT: "4100", SYNC_INSTANCE_ID: "a" })).toMatchObject({
      port: 4100,
      instanceId: "a",
    });
  });

  it("rejects an invalid port", () => {
    expect(() => loadConfig({ SYNC_PORT: "abc" })).toThrow();
  });
});
