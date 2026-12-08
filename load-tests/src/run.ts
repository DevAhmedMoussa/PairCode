import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { createPrismaClient } from "@paircode/db";
import { Histogram } from "./histogram.js";
import { resetDocuments, seed, storedText, type RoomSpec } from "./seed.js";
import type { FromWorker, ToWorker, WorkerInput } from "./worker.js";

/**
 * Load and chaos test (spec "Load test" and "Chaos test").
 *
 *   pnpm load                                   1, 2 and 4 instances, 1,000 clients
 *   pnpm load -- --instances 2 --chaos          kill one instance halfway through
 *   pnpm load -- --instances 2 --ramp 1000,2000,3000
 *                                               find where p95 passes 100 ms
 *
 * It starts real sync instances (apps/sync/dist) against the local Postgres and Redis,
 * seeds users/projects/documents through Prisma, drives simulated editors from worker
 * threads, then checks convergence, lost edits, reconnect times and what Postgres holds.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const envFile = path.join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { values: args } = parseArgs({
  options: {
    instances: { type: "string", default: "1,2,4" },
    rooms: { type: "string", default: "100" },
    "per-room": { type: "string", default: "10" },
    cps: { type: "string", default: "5" },
    warmup: { type: "string", default: "10" },
    duration: { type: "string", default: "60" },
    workers: { type: "string", default: "4" },
    chaos: { type: "boolean", default: false },
    ramp: { type: "string" },
    out: { type: "string" },
  },
});

const DATABASE_URL = need("DATABASE_URL");
const REDIS_URL = need("REDIS_URL");
const SECRET = need("SYNC_JWT_SECRET");
const BASE_PORT = 4101;
const BASE_METRICS_PORT = 9501;

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set (root .env or environment)`);
  return value;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- Sync instances ----------------------------------------------------------------------

type Instance = { id: string; url: string; metricsUrl: string; child: ChildProcess; pid: number };

async function startInstances(count: number, tag: string): Promise<Instance[]> {
  const entry = path.join(root, "apps/sync/dist/index.js");
  if (!existsSync(entry))
    throw new Error("apps/sync is not built: run `pnpm --filter @paircode/sync build`");
  const logDir = path.join(os.tmpdir(), "paircode-load");
  mkdirSync(logDir, { recursive: true });
  const instances: Instance[] = [];
  for (let i = 0; i < count; i++) {
    const id = `load-${tag}-${i + 1}`;
    const log = openSync(path.join(logDir, `${id}.log`), "w");
    const nodeArgs = process.env.LOAD_CPU_PROF ? ["--cpu-prof", `--cpu-prof-dir=${logDir}`] : [];
    const child = spawn(process.execPath, [...nodeArgs, entry], {
      cwd: path.join(root, "apps/sync"),
      env: {
        ...process.env,
        NODE_ENV: "production",
        SYNC_PORT: String(BASE_PORT + i),
        SYNC_METRICS_PORT: String(BASE_METRICS_PORT + i),
        SYNC_INSTANCE_ID: id,
        SYNC_HOST: "127.0.0.1",
        REDIS_URL,
        DATABASE_URL,
      },
      stdio: ["ignore", log, log, "ipc"],
    });
    instances.push({
      id,
      url: `ws://127.0.0.1:${BASE_PORT + i}`,
      metricsUrl: `http://127.0.0.1:${BASE_METRICS_PORT + i}/metrics`,
      child,
      pid: child.pid!,
    });
  }
  for (const instance of instances) {
    const health = instance.url.replace("ws://", "http://") + "/healthz";
    for (let attempt = 0; ; attempt++) {
      if (
        await fetch(health).then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      if (attempt > 100) throw new Error(`${instance.id} did not start (log in ${logDir})`);
      await sleep(100);
    }
  }
  return instances;
}

function stopInstances(instances: Instance[]): Promise<void> {
  return Promise.all(
    instances.map(
      (i) =>
        new Promise<void>((resolve) => {
          if (i.child.exitCode !== null || i.child.signalCode !== null) return resolve();
          i.child.once("exit", () => resolve());
          // Graceful (flush, snapshot, release locks); hard kill if it takes too long.
          i.child.send("shutdown");
          setTimeout(() => i.child.kill(), 15_000).unref();
        }),
    ),
  ).then(() => undefined);
}

/** A few numbers from an instance's /metrics (null once it is dead). */
async function scrape(instance: Instance): Promise<{
  cpuSeconds: number;
  rss: number;
  connections: number;
  fanout: Map<string, number>;
} | null> {
  const body = await fetch(instance.metricsUrl).then(
    (r) => r.text(),
    () => null,
  );
  if (!body) return null;
  const value = (name: string) =>
    Number(new RegExp(`^${name}\\{[^}]*\\} (\\S+)`, "m").exec(body)?.[1] ?? NaN);
  const fanout = new Map<string, number>();
  for (const m of body.matchAll(
    /^update_fanout_seconds_bucket\{[^}]*le="([^"]+)"[^}]*\} (\S+)/gm,
  )) {
    fanout.set(m[1]!, (fanout.get(m[1]!) ?? 0) + Number(m[2]));
  }
  return {
    cpuSeconds: value("process_cpu_seconds_total"),
    rss: value("process_resident_memory_bytes"),
    connections: value("ws_connections"),
    fanout,
  };
}

/** p95 upper bound (bucket edge) from cumulative bucket deltas. */
function bucketQuantile(start: Map<string, number>, end: Map<string, number>, q: number): number {
  const edges = [...end.keys()].sort((a, b) =>
    a === "+Inf" ? 1 : b === "+Inf" ? -1 : Number(a) - Number(b),
  );
  const total = (end.get("+Inf") ?? 0) - (start.get("+Inf") ?? 0);
  if (total <= 0) return Number.NaN;
  for (const edge of edges) {
    if ((end.get(edge) ?? 0) - (start.get(edge) ?? 0) >= q * total) return Number(edge) * 1000;
  }
  return Number.POSITIVE_INFINITY;
}

// --- One scenario ------------------------------------------------------------------------

type ScenarioResult = {
  instances: number;
  clients: number;
  rooms: number;
  chaos: boolean;
  latencyMs: { p50: number; p95: number; p99: number; max: number; samples: number };
  over100ms: number;
  serverFanoutP95Ms: number;
  keystrokesPerSecond: number;
  /** Keystrokes the driver skipped because it fell behind (should be ~0 for a valid run). */
  skippedKeystrokes: number;
  driverCpuPercent: number;
  perInstance: Array<{
    id: string;
    cpuPercent: number;
    maxRssMb: number;
    connections: number;
    killed: boolean;
  }>;
  reconnect: { count: number; p95Ms: number; maxMs: number; stillDisconnected: number } | null;
  roomsConverged: number;
  roomsNoEditsLost: number;
  roomsPersisted: number;
};

async function scenario(opts: {
  instances: number;
  specs: RoomSpec[];
  chaos: boolean;
  warmupS: number;
  durationS: number;
  cps: number;
  workers: number;
}): Promise<ScenarioResult> {
  const tag = `${opts.instances}x${opts.chaos ? "c" : ""}${Date.now().toString(36)}`;
  const clients = opts.specs.reduce((n, s) => n + s.users.length, 0);
  console.log(
    `\n== ${opts.instances} instance(s), ${clients} clients in ${opts.specs.length} rooms${opts.chaos ? ", CHAOS" : ""}`,
  );
  const resetDb = createPrismaClient(DATABASE_URL);
  await resetDocuments(resetDb, opts.specs);
  await resetDb.$disconnect();
  const instances = await startInstances(opts.instances, tag);
  const urls = instances.map((i) => i.url);

  const workerCount = Math.min(opts.workers, opts.specs.length);
  const shares: RoomSpec[][] = Array.from({ length: workerCount }, () => []);
  opts.specs.forEach((spec, i) => shares[i % workerCount]!.push(spec));
  const workers = shares.map(
    (rooms) =>
      new Worker(new URL("./worker.js", import.meta.url), {
        workerData: {
          rooms,
          urls,
          secret: SECRET,
          charsPerSecond: opts.cps,
          connectPerSecond: 250 / workerCount,
        } satisfies WorkerInput,
      }),
  );
  const results: Array<Extract<FromWorker, { type: "result" }>> = [];
  const connected = workers.map(
    (w) =>
      new Promise<void>((resolve, reject) => {
        w.on("error", reject);
        w.on("message", (m: FromWorker) => {
          if (m.type === "connected") resolve();
          else results.push(m);
        });
      }),
  );
  const send = (m: ToWorker) => workers.forEach((w) => w.postMessage(m));
  await Promise.all(connected);
  console.log(`   all ${clients} clients connected and synced; typing`);

  send({ type: "start" });
  await sleep(opts.warmupS * 1000);
  const before = await Promise.all(instances.map(scrape));
  const maxRss = instances.map(() => 0);
  const startedAt = performance.now();
  const driverCpuStart = process.cpuUsage();
  send({ type: "measure", on: true });

  let killed: Instance | null = null;
  const sampler = setInterval(() => {
    void Promise.all(instances.map(scrape)).then((now) =>
      now.forEach((s, i) => s && (maxRss[i] = Math.max(maxRss[i]!, s.rss))),
    );
  }, 2000);
  if (opts.chaos) {
    await sleep((opts.durationS * 1000) / 2);
    killed = instances[0]!;
    console.log(`   CHAOS: killing ${killed.id} (pid ${killed.pid}) without warning`);
    killed.child.kill("SIGKILL");
    await sleep((opts.durationS * 1000) / 2);
  } else {
    await sleep(opts.durationS * 1000);
  }
  const elapsedS = (performance.now() - startedAt) / 1000;
  const driverCpu = process.cpuUsage(driverCpuStart);
  const driverCpuPercent = Math.round(((driverCpu.user + driverCpu.system) / 1e6 / elapsedS) * 100);
  const after = await Promise.all(instances.map(scrape));
  clearInterval(sampler);

  send({ type: "measure", on: false });
  send({ type: "stop" });
  while (results.length < workers.length) await sleep(100);
  await Promise.all(workers.map((w) => w.terminate()));

  // What Postgres holds must equal what the clients converged on. After a kill, the
  // surviving instance takes the lock within one TTL (10 s) and writes its full state.
  await sleep(opts.chaos ? 13_000 : 3_000);
  const db = createPrismaClient(DATABASE_URL);
  let persisted = 0;
  const roomResults = results.flatMap((r) => r.rooms);
  for (const room of roomResults.filter((r) => !r.noEditsLost).slice(0, 3)) {
    console.log(`   edits missing in ${room.docName}:`, JSON.stringify(room.mismatches));
  }
  for (const room of roomResults) {
    if ((await storedText(db, room.docName)) === room.text) persisted += 1;
  }
  await db.$disconnect();
  await stopInstances(instances);

  const histogram = new Histogram();
  for (const r of results) histogram.merge(new Histogram(r.histogram));
  const fanStart = new Map<string, number>();
  const fanEnd = new Map<string, number>();
  before.forEach((s) => s?.fanout.forEach((v, k) => fanStart.set(k, (fanStart.get(k) ?? 0) + v)));
  after.forEach((s, i) => {
    // A killed instance's counters are gone; leave its share out of both sides.
    if (!s) before[i]?.fanout.forEach((v, k) => fanStart.set(k, (fanStart.get(k) ?? 0) - v));
    s?.fanout.forEach((v, k) => fanEnd.set(k, (fanEnd.get(k) ?? 0) + v));
  });
  const reconnects = results.flatMap((r) => r.reconnectMs).sort((a, b) => a - b);
  const typed = results.reduce((n, r) => n + r.typed, 0);

  const result: ScenarioResult = {
    instances: opts.instances,
    clients,
    rooms: opts.specs.length,
    chaos: opts.chaos,
    latencyMs: {
      p50: histogram.quantile(0.5),
      p95: histogram.quantile(0.95),
      p99: histogram.quantile(0.99),
      max: histogram.quantile(1),
      samples: histogram.total,
    },
    over100ms: histogram.fractionAbove(100),
    serverFanoutP95Ms: bucketQuantile(fanStart, fanEnd, 0.95),
    keystrokesPerSecond: Math.round(typed / (opts.warmupS + elapsedS)),
    skippedKeystrokes: results.reduce((n, r) => n + r.skipped, 0),
    driverCpuPercent,
    perInstance: instances.map((inst, i) => {
      const a = after[i];
      const b = before[i];
      return {
        id: inst.id,
        cpuPercent: a && b ? Math.round(((a.cpuSeconds - b.cpuSeconds) / elapsedS) * 100) : NaN,
        maxRssMb: Math.round(maxRss[i]! / 1024 / 1024),
        connections: b?.connections ?? 0,
        killed: inst === killed,
      };
    }),
    reconnect: opts.chaos
      ? {
          count: reconnects.length,
          p95Ms: Math.round(reconnects[Math.floor(reconnects.length * 0.95)] ?? NaN),
          maxMs: Math.round(reconnects.at(-1) ?? NaN),
          stillDisconnected: results.reduce((n, r) => n + r.stillDisconnected, 0),
        }
      : null,
    roomsConverged: roomResults.filter((r) => r.converged).length,
    roomsNoEditsLost: roomResults.filter((r) => r.noEditsLost).length,
    roomsPersisted: persisted,
  };
  print(result);
  return result;
}

function print(r: ScenarioResult): void {
  const l = r.latencyMs;
  console.log(
    `   e2e latency: p50 ${l.p50.toFixed(1)} ms, p95 ${l.p95.toFixed(1)} ms, p99 ${l.p99.toFixed(1)} ms, max ${l.max.toFixed(0)} ms (${l.samples} samples, ${(r.over100ms * 100).toFixed(2)}% over 100 ms)`,
  );
  console.log(
    `   server fan-out p95 <= ${r.serverFanoutP95Ms} ms; ${r.keystrokesPerSecond} keystrokes/s (${r.skippedKeystrokes} skipped); driver CPU ${r.driverCpuPercent}%`,
  );
  for (const i of r.perInstance) {
    console.log(
      `   ${i.id}: ${i.connections} conns, CPU ${i.cpuPercent}%, max RSS ${i.maxRssMb} MB${i.killed ? " (killed)" : ""}`,
    );
  }
  if (r.reconnect) {
    console.log(
      `   reconnects: ${r.reconnect.count}, p95 ${r.reconnect.p95Ms} ms, max ${r.reconnect.maxMs} ms, still disconnected ${r.reconnect.stillDisconnected}`,
    );
  }
  console.log(
    `   rooms converged ${r.roomsConverged}/${r.rooms}, no edits lost ${r.roomsNoEditsLost}/${r.rooms}, Postgres matches ${r.roomsPersisted}/${r.rooms}`,
  );
}

// --- Main --------------------------------------------------------------------------------

const perRoom = Number(args["per-room"]);
const common = {
  warmupS: Number(args.warmup),
  durationS: Number(args.duration),
  cps: Number(args.cps),
  workers: Number(args.workers),
};
const instanceCounts = args.instances.split(",").map(Number);
const roomCounts = args.ramp
  ? args.ramp.split(",").map((clients) => Math.ceil(Number(clients) / perRoom))
  : [Number(args.rooms)];

const db = createPrismaClient(DATABASE_URL);
const allSpecs = await seed(db, Math.max(...roomCounts), perRoom);
await db.$disconnect();

const results: ScenarioResult[] = [];
for (const instances of instanceCounts) {
  for (const rooms of roomCounts) {
    const result = await scenario({
      ...common,
      instances,
      specs: allSpecs.slice(0, rooms),
      chaos: args.chaos,
    });
    results.push(result);
    if (args.ramp && result.latencyMs.p95 > 100) {
      console.log(`   p95 passed 100 ms at ${result.clients} clients; stopping the ramp`);
      break;
    }
    // Let the previous run's persistence locks expire before the next one starts.
    await sleep(2_000);
  }
}

const out =
  args.out ??
  path.join(
    root,
    "load-tests",
    "results",
    `${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(
  out,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      machine: {
        cpu: os.cpus()[0]?.model.trim(),
        threads: os.cpus().length,
        memoryGb: Math.round(os.totalmem() / 1024 ** 3),
        platform: `${os.type()} ${os.release()}`,
        node: process.version,
      },
      args,
      results,
    },
    null,
    2,
  ),
);
console.log(`\nResults written to ${path.relative(root, out)}`);
