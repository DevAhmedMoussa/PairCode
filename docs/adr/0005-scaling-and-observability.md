# ADR 0005: Horizontal scaling, reliability limits, metrics and load testing

Date: 2026-12-08 · Status: accepted

## Context

Phase 4 covers several pieces:

- Run any number of stateless sync instances behind a load balancer.
- Keep exactly one writer per document.
- Survive instance crashes and deploys.
- Enforce limits and backpressure.
- Export Prometheus metrics with a Grafana dashboard.
- Measure latency at 1, 2 and 4 instances, plus a chaos test.

Acceptance: two users on different instances see each other's edits; p95 end-to-end latency under 100 ms at the tested load; killing an instance loses no edits.

## Decisions

**Redis bridge, as in the spec** ([redis-bridge.ts](../../apps/sync/src/redis-bridge.ts)). Each loaded room subscribes to two channels:

- `doc:{docName}` carries document updates;
- `aw:{docName}` carries awareness and room broadcasts.

Every message starts with the publishing instance's id, and an instance ignores its own messages. An update is applied to the local replica, sent to local peers, and published to Redis, all in the same synchronous `doc.on("update")` handler. Updates that arrive from Redis are applied with a `REMOTE_ORIGIN`, so they are relayed to local peers but never published again (no echo loops). The bridge sits behind a `Bus` interface: Redis in production, an in-process hub in tests. That way the bridge tests run two real instances in one process.

**Catch-up between instances uses the Yjs handshake.** Redis pub/sub is fire-and-forget: a message published while an instance was loading a room, or while its Redis connection was down, is lost. So when an instance attaches a room, and after every Redis reconnect, it publishes `hello` with its state vector. Every other instance replies with:

1. the updates the sender lacks (`encodeStateAsUpdate(doc, theirVector)`, i.e. sync step 2);
2. its own state vector, so the sender can send back what _they_ lack;
3. the awareness of its own peers, so the newcomer sees who is connected elsewhere.

This is spec rule 5, and it means a missed message is repaired by the next reconnect or room load rather than lost.

**One writer per document: `persist:{docName}`** ([bus.ts](../../apps/sync/src/bus.ts) `RedisLocks`, [persistence.ts](../../apps/sync/src/persistence.ts) `PersistLease`):

- Locking. Taken with `SET NX PX 10000` and renewed every TTL/3 with a compare-and-extend Lua script, so an instance can only extend a lock it owns. Released with compare-and-delete on unload and on shutdown.
- Non-holders. They drop what they would have buffered, because the holder receives the same updates through Redis.
- Taking over. When an instance _gains_ the lock later (the holder crashed, or unloaded the room), it writes its **whole state** as one log row. That covers whatever the previous holder had buffered but not flushed (up to 500 ms). Yjs ignores duplicates on load, and the next compaction folds the row away.
- At load. Gaining the lock when the room is first loaded doesn't need that write: the instance just loaded exactly what Postgres has.
- Redis unreachable. The last known holder state is kept for one TTL. After that the instance stops writing, because it can't prove it still holds the lock. Edits stay in memory and in every client, and whoever holds the lock once Redis is back writes its full state.

**Limits are enforced on the server** ([limits.ts](../../apps/sync/src/limits.ts)):

| Limit                       | How                                                                                                                                                                            | Close code                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| 50 updates/s per connection | Token bucket: a burst of 50 (a paste, the post-offline handshake), then 50/s                                                                                                   | 4008 (client reconnects with backoff) |
| 2 MB per document           | Size kept as an upper bound (last exact size + bytes since); re-measured exactly only near the limit; a refused update is never applied                                        | 4009 (client stops; toast)            |
| 10 editors per room         | Distinct editor users among this instance's peers; a second tab of the same user doesn't count; viewers don't count                                                            | 4010 (new code; client stops; toast)  |
| Backpressure                | Above 1 MB queued, awareness and broadcasts to that socket are dropped, never document updates; above 8 MB the socket is terminated, and its reconnect handshake catches it up | n/a (terminate)                       |

**Write coalescing per socket** ([connection.ts](../../apps/sync/src/connection.ts)). Profiling the load test showed most of the server's CPU in `writev`: one syscall per WebSocket frame, and every keystroke becomes one frame per other person in the room.

- The first frame sent to a socket in an event-loop pass corks its TCP socket; `setImmediate` uncorks it at the end of the pass.
- Under load, many updates for a room arrive in the same pass, so their frames leave in one syscall. When idle, nothing waits, because the pass ends at once.
- Measured: 300 clients on 2 instances went from 100% CPU and p95 741 ms to 68% CPU and p95 13 ms.
- It reaches into `ws`'s underlying socket (`_socket`), a private field; if a `ws` upgrade removes it, the code falls back to plain sends.

**Graceful shutdown** ([server.ts](../../apps/sync/src/server.ts)): health turns 503, the instance stops accepting connections and flushes every document, then closes sockets with `4000`. The client reconnects at once, and the load balancer routes it to another instance. The instance then flushes and snapshots what arrived meanwhile, releases its locks (so the instances now hosting those rooms take over writing immediately) and unsubscribes. Windows has no SIGTERM, so the process also accepts a `"shutdown"` IPC message.

**Metrics** ([metrics.ts](../../apps/sync/src/metrics.ts)): prom-client, one registry per instance (labelled `instance_id`), served on a **separate port** (`SYNC_METRICS_PORT`, default 9464) that nginx never proxies.

- From the spec: `ws_connections`, `rooms_loaded`, `docs_in_memory_bytes`, `update_fanout_seconds` (labelled `source=local|remote`), `redis_publish_errors_total`, `persist_flush_seconds`.
- Additions: `persist_locks_held`, `redis_messages_received_total`, `ws_closes_total{code}`, `awareness_dropped_total`, and Node defaults (CPU, RSS, event-loop lag).
- `e2e_latency_seconds` needs a sender's timestamp and a receiver's arrival time, so the load-test driver measures and reports it.

Docker compose runs `sync-1` and `sync-2` behind nginx (`least_conn`, no sticky sessions), with Prometheus on :9090 and Grafana on :3001. The dashboard is provisioned from `infra/grafana/dashboards/sync.json`.

**Load test: a Node driver instead of k6 (a deviation from the spec).** k6 can open WebSockets, but it can't run Yjs. Faking the binary protocol would only measure the server relaying bytes, not real clients merging CRDT updates, and our server validates updates and would reject fakes. So the driver ([load-tests/](../../load-tests)):

- runs real `Y.Doc` clients speaking the same y-websocket protocol as the browser, from worker threads;
- uses real JWTs and real Postgres membership, so every join goes through authorisation;
- starts the real sync instances.

How it measures:

- **End-to-end latency.** A keystroke's struct id `(clientID, clock)` is timestamped by its sender. The time is recorded when another client's Y.Doc has applied it. Both clients are in the same thread, so the same clock is used.
- **Correctness.** Each client types its own letter at random positions. Afterwards every room must have converged, contain exactly as many of each letter as that client typed, and match what Postgres holds.
- **Chaos test.** `--chaos` kills one instance with SIGKILL halfway through, measures each client's reconnect time, and then checks for lost edits as above.

It runs inside a Linux container on the compose network (`docker compose --profile load run --rm load`), so Windows' per-syscall socket cost doesn't skew the server numbers.

## Consequences

- Each update reaches every instance with the room loaded, even ones with no editors typing. That's fine at our room sizes; a room spread over many instances costs one Redis message per update per instance.
- The editor limit is per instance: a room spread over N instances could have up to 10·N editors. An exact global count would need a Redis counter per room with cleanup on crash; not worth it yet.
- During a Redis outage, instances keep serving their local clients, but rooms split across instances diverge until Redis returns. The catch-up handshake then converges them.
