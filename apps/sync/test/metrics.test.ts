import { afterEach, expect, it } from "vitest";
import { startTestEnv, waitFor, waitForSynced, type TestEnv } from "./helpers.js";

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

it("serves the spec's Prometheus metrics on a separate port", async () => {
  env = await startTestEnv({ metricsPort: 0, persistence: { flushMs: 10 } });
  const room = env.room();
  const ana = env.client(room, await env.token("ana"));
  const omar = env.client(room, await env.token("omar"));
  await Promise.all([waitForSynced(ana), waitForSynced(omar)]);
  ana.text.insert(0, "measure me");
  await waitFor(() => omar.text.length === 10);
  await new Promise((r) => setTimeout(r, 50)); // one flush

  const port = env.server.metricsPort!;
  expect(port).not.toBe(env.server.port);
  const body = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
  for (const name of [
    "ws_connections",
    "rooms_loaded",
    "docs_in_memory_bytes",
    "update_fanout_seconds_bucket",
    "redis_publish_errors_total",
    "persist_flush_seconds_bucket",
  ]) {
    expect(body).toContain(name);
  }
  expect(body).toMatch(/ws_connections\{instance_id="test"\} 2/);
  expect(body).toMatch(/rooms_loaded\{instance_id="test"\} 1/);
  expect(body).toMatch(/update_fanout_seconds_count\{instance_id="test",source="local"\} [1-9]/);
  expect(body).toMatch(/persist_flush_seconds_count\{instance_id="test"\} [1-9]/);
  // The public port doesn't expose metrics.
  expect((await fetch(`http://127.0.0.1:${env.server.port}/metrics`)).status).toBe(404);
});
