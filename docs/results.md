# Load and chaos test results (Phase 4)

Measured 2026-12-08 with the load driver in [load-tests/](../load-tests/) (why not k6: [ADR 0005](adr/0005-scaling-and-observability.md)). Raw numbers: [load-tests/results/](../load-tests/results/).

## Setup

- **Machine:** one laptop, AMD Ryzen 5 4600H (6 cores / 12 threads), 23 GB RAM. Docker Desktop's Linux VM had all 12 threads and 11 GB.
- **Everything on that one machine, in a Linux container:** the sync instances, the simulated users, Postgres and Redis. Linux because Windows makes every socket write unusually expensive (ADR 0005).
- **Workload (spec):** rooms of 10 people; each person types 5 characters per second into the shared file and moves their cursor. Each simulated person holds a real Yjs document and decodes every update, like a browser.
- **Latency** = time from a keystroke on one simulated client until it appears in the document of every other client in the room (end to end: client → sync instance → Redis (if needed) → instance → client). p50/p95/p99 over all deliveries, after a warm-up.
- **Correctness checks after every run:** all copies identical, every typed character present, Postgres text equal to the live text.
- Command: `docker compose --profile load run --rm load --instances 2 --ramp 300,400,500 …` (see the README).

## Results

### Where p95 crosses 100 ms (ramps, 30 s per step)

| Instances | Clients | p50    | p95       | p99    | CPU per instance | Max RSS per instance |
| --------- | ------- | ------ | --------- | ------ | ---------------- | -------------------- |
| 1         | 200     | 1.3 ms | 3.8 ms    | 12 ms  | 62%              | 277 MB               |
| 1         | 300     | 1.7 ms | 8.2 ms    | 25 ms  | 84%              | 327 MB               |
| 1         | 400     | 3.0 ms | 28 ms     | 57 ms  | 100%             | 345 MB               |
| 1         | 500     | 5.8 ms | 51 ms     | 102 ms | 105%             | 353 MB               |
| 1         | **600** | 15 ms  | **87 ms** | 154 ms | 107%             | 384 MB               |
| 1         | 800     | 78 ms  | 214 ms ✗  | 318 ms | 109%             | 419 MB               |
| 2         | 300     | 2.1 ms | 9.8 ms    | 23 ms  | 77%              | 289 MB               |
| 2         | 400     | 3.5 ms | 22 ms     | 51 ms  | 93%              | 285 MB               |
| 2         | **500** | 7.7 ms | **52 ms** | 122 ms | 103%             | 321 MB               |
| 2         | 600     | 17 ms  | 141 ms ✗  | 220 ms | 106%             | 315 MB               |
| 4         | **400** | 7.8 ms | **32 ms** | 55 ms  | 98%              | 269 MB               |
| 4         | 600     | 33 ms  | 131 ms ✗  | 205 ms | 102%             | 291 MB               |

Every run: all rooms converged, no edits lost, Postgres matched. The server's own forwarding time (fan-out, measured inside the instance) stayed **≤ 0.5 ms at p95** in every run.

### The spec scenario: 1,000 clients in 100 rooms (60 s)

| Instances | p50    | p95     | p99     | Driver CPU | Keystrokes skipped by the driver |
| --------- | ------ | ------- | ------- | ---------- | -------------------------------- |
| 1         | 453 ms | 1229 ms | 1725 ms | 519%       | 22,636                           |
| 2         | 352 ms | 963 ms  | 2140 ms | 589%       | 35,726                           |
| 4         | 473 ms | 1174 ms | 1520 ms | 610%       | 52,031                           |

Correctness held here too (100/100 rooms converged, nothing lost, Postgres matched), but **the latency target was not met on this machine**, and these numbers mostly measure the laptop, not the server:

- The simulated users alone needed 5–6 of the 12 threads, and still fell behind: they skipped tens of thousands of keystrokes because they couldn't send them on time. A skipped keystroke means the driver itself is saturated.
- Every instance sat at ~100% of a core, and adding instances didn't help, because they compete for the same 12 threads as the driver, Postgres and Redis. On separate machines, more instances add capacity; on one laptop they only add overhead (Redis hops, more processes).
- Meanwhile the server's internal fan-out stayed under 0.25 ms p95. The delay is queueing for CPU, not slow server code.

**Honest summary:** on this laptop, one instance keeps p95 under 100 ms up to about **600 concurrent typists** (60 rooms). The 1,000-client run needs the driver on a separate machine (or two) to measure the server rather than the laptop; that is planned for Phase 6, when the app is deployed.

### Chaos test: kill an instance mid-run (2 instances, 400 clients, 60 s)

One instance (200 connections) was killed with SIGKILL, no warning, in the middle of the run.

- **Reconnects:** all 200 clients reconnected to the surviving instance: p95 **1.6 s**, max **1.7 s** (spec: within 5 s). None stayed disconnected.
- **Data:** all 40 rooms converged, no edits lost, Postgres matched. The survivor took over the dead instance's persistence locks once they expired and wrote its full state.
- **Latency over the whole run, including the outage:** p50 3.5 ms, p95 23 ms, p99 364 ms (the p99 is keystrokes typed during the ~1.7 s reconnect).

## The optimisation that mattered: write coalescing

Earlier runs had the instances at 100% CPU with only ~300 clients. A CPU profile showed most of the time went into socket writes: every keystroke is sent separately to the 9 other people in its room. The fix: when an instance first writes to a socket during an event-loop turn, it **corks** the socket, and **uncorks** it right after that turn (`setImmediate`). All the messages for that person in the same turn leave in one write; when the server is idle, nothing waits.

Same test (300 clients, 2 instances), before → after:

- instance CPU: 100% → 68%;
- p95: 741 ms → 13 ms.

## Earlier runs that were discarded

The first full battery ran while browser tests and builds were running on the same laptop. Every correctness check still passed, but the latencies were 5–30× worse at the same load, so those results were thrown away and the battery was rerun with the machine otherwise idle. The numbers above are from that quiet rerun.
