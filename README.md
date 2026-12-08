# PairCode

A browser-based, real-time collaborative code editor: several developers edit the same files at once, with live cursors and follow mode, built on Yjs CRDTs. See [docs/SPEC.md](docs/SPEC.md).

> Status: **Phase 5**. Sign in with GitHub, create a project (or import a public GitHub repository), invite people as editors or viewers, and edit a shared file tree together: tabs, live cursors, a presence bar with typing indicators, follow mode, "Bring everyone here" and per-user undo. Each file has version history with a diff view, named versions and undoable restore; line comments that stay on their line; a project chat; and zip export. Any number of sync instances share rooms through Redis, with a single Postgres writer per document, limits, backpressure, graceful shutdown and Prometheus metrics. How the sync works: [docs/sync-protocol.md](docs/sync-protocol.md). Load and chaos test results: [docs/results.md](docs/results.md).

## Run locally

Everything (Postgres, Redis, S3-compatible storage via SeaweedFS, migrations, web, sync):

```sh
docker compose up --build
```

- Web: http://localhost:3000 (health: `/api/health`)
- Sync: ws://localhost:4000, which is nginx in front of two instances, `sync-1` and `sync-2` (health: http://localhost:4000/healthz)
- Grafana: http://localhost:3001 (anonymous, read-only; dashboard "PairCode sync servers"). Prometheus: http://localhost:9090
- S3 API (SeaweedFS): http://localhost:8333 (access key `paircode`, secret `paircode-secret`)

Without Docker for the apps (Node 24, pnpm 10):

```sh
pnpm install
cp .env.example .env               # one root .env drives web, sync and Prisma
docker compose up -d postgres redis
pnpm db:deploy                     # apply migrations
pnpm dev                           # web on :3000, sync on :4000
```

- The compose Postgres is published on host port **5433** (5432 is usually taken by a local install); `.env.example` already points there.
- Set `SYNC_JWT_SECRET` and `AUTH_SECRET` in `.env` to random strings of at least 32 characters (`openssl rand -base64 32`).
- **GitHub sign-in:** create an OAuth app at GitHub → Settings → Developer settings → OAuth Apps, with callback URL `http://localhost:3000/api/auth/callback/github`, and put its id and secret in `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET`.
- **Dev login (no GitHub needed):** with `AUTH_DEV_LOGIN=true` the sign-in page offers fixed test users Ana, Omar and Vera. It refuses to start in production. To be two people at once, use `http://localhost:3000` in one tab and `http://127.0.0.1:3000` in another: they have separate cookies.
- `docker compose up` runs the web image in production mode, so it has GitHub sign-in only.
- Redis bridge tests against a real Redis run only when `TEST_REDIS_URL` is set (CI sets it; locally `redis://localhost:6379`).
- Database integration tests run only when `TEST_DATABASE_URL` is set (CI sets it). Locally they use a separate database, which you create once:

  ```sh
  docker compose exec postgres createdb -U paircode paircode_test
  DATABASE_URL=postgresql://paircode:paircode@localhost:5433/paircode_test pnpm db:deploy
  ```

## Scripts

| Command                                      | What it does                                                                                                                                                                             |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                   | Run web and sync in watch mode                                                                                                                                                           |
| `pnpm build`                                 | Build all packages and apps                                                                                                                                                              |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | Checks run in CI                                                                                                                                                                         |
| `pnpm e2e`                                   | Playwright: co-editing, follow mode, undo, offline merge, comments, restore, chat (needs Postgres; starts or reuses web and sync dev servers)                                            |
| `pnpm load`                                  | Load test at 1, 2 and 4 sync instances (needs Postgres and Redis); `pnpm load -- --instances 2 --chaos` kills one mid-test. Containerised: `docker compose --profile load run --rm load` |
| `pnpm db:migrate`                            | Create a new migration from schema changes (dev)                                                                                                                                         |

## Layout

```
apps/web          Next.js app (UI + REST route handlers)
apps/sync         WebSocket sync server
packages/protocol Shared room names, wire messages, awareness types, limits
packages/editor   Monaco + Yjs binding and live cursors
packages/db       Prisma schema, migrations, client
load-tests        Load and chaos test driver (simulated Yjs editors)
infra/docker      Multi-target Dockerfile
infra/nginx       Load balancer for the sync instances
infra/prometheus  Scrape config; infra/grafana: datasource + dashboard
docs/             Spec and ADRs
```
