# ADR 0007: Deploy on Render

Date: 2026-12-09 · Status: accepted

## Context

Phase 6 puts PairCode on the internet with HTTPS/WSS. Acceptance: two people on different networks can pair through the live URL with no setup beyond signing in. The spec suggests Fly.io or Kubernetes. The owner chose Render.

## Decisions

**Render, described by a Blueprint** ([render.yaml](../../render.yaml)). It defines:

- `paircode-web` (Next.js) and `paircode-sync` (WebSocket server): Docker web services;
- `paircode-db`: Render Postgres, private network only;
- `paircode-shared`: an environment group holding `SYNC_JWT_SECRET`, which Render generates and both services share.

Render terminates TLS, so browsers use `https://` and `wss://`. Its proxy supports WebSockets. Pushes to `main` deploy once GitHub checks (CI) pass (`autoDeployTrigger: checksPass`).

**Free plans by default.** The owner hasn't chosen a paid plan, so the Blueprint bills nothing. The trade-offs:

- services sleep after 15 minutes idle and take about a minute to wake;
- free Postgres expires after 30 days;
- one instance per service.

Upgrading is a `plan:` change per service. Redis isn't deployed: with one sync instance `REDIS_URL` stays unset and the bridge is off (ADR 0005). Adding a second instance needs a paid plan plus a Key Value service.

**One Dockerfile per Render service** ([infra/render/](../../infra/render/)). Render builds a Dockerfile's last stage and has no setting to pick a `--target`, so the shared multi-target Dockerfile (still used by Compose) can't be reused as-is.

**Migrations run when the sync server starts.** `preDeployCommand` is only available on paid plans. The sync image keeps the Prisma CLI and runs `prisma migrate deploy` before `node dist/index.js`. Prisma takes a Postgres advisory lock, so two instances starting together can't both migrate. On a paid plan this can move to `preDeployCommand`.

**The sync URL is runtime configuration.** `NEXT_PUBLIC_SYNC_URL` was inlined into the browser bundle at build time, so changing the sync server's address meant rebuilding. Now the web server reads `SYNC_PUBLIC_URL` when it issues a WebSocket token and returns it with the token. The client sets the provider's server URL before connecting. Local dev still uses `NEXT_PUBLIC_SYNC_URL` or the "same host, port 4000" default.

**WebSocket Origin allow-list** (spec security section). With `SYNC_ALLOWED_ORIGINS` set, the sync server refuses any upgrade whose `Origin` isn't listed, with HTTP 401 before the WebSocket opens. A connection still needs a valid token; this stops another website from opening connections from a signed-in visitor's browser. Unset means any origin, for local dev and tests.

**Platform port.** The sync server listens on `SYNC_PORT`, else `PORT` (which Render sets), else 4000. Metrics are off in production (`SYNC_METRICS_PORT=off`): Render routes one port per service, and Prometheus and Grafana remain a local tool.

## Consequences

- First deploy: the owner creates a GitHub OAuth app and enters five values: the GitHub id and secret, `AUTH_URL`, `SYNC_PUBLIC_URL` and `SYNC_ALLOWED_ORIGINS`.
- `AUTH_URL` is required. The Next.js standalone server only knows its bind address (`0.0.0.0:10000`), and Render doesn't send `X-Forwarded-Host`, so without it Auth.js built GitHub callback URLs pointing at `https://0.0.0.0:10000` (found on the first deploy).
- On the free plan, the first visitor after a quiet period waits about a minute, and the database must be upgraded (or recreated) within 30 days.
- No Kubernetes or autoscaling; the multi-instance behaviour is shown by the local Compose setup and the load tests (docs/results.md).
