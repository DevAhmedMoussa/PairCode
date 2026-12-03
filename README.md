# PairCode

A browser-based, real-time collaborative code editor: several developers edit the same files at once, with live cursors and follow mode, built on Yjs CRDTs. See [docs/SPEC.md](docs/SPEC.md).

> Status: **Phase 1**. Two people can edit one shared demo file in real time with live cursors: open http://localhost:3000/demo in two windows. How the sync works: [docs/sync-protocol.md](docs/sync-protocol.md).

## Run locally

Everything (Postgres, Redis, S3-compatible storage via SeaweedFS, migrations, web, sync):

```sh
docker compose up --build
```

- Web: http://localhost:3000 (health: `/api/health`)
- Sync server: ws://localhost:4000 (health: http://localhost:4000/healthz)
- S3 API (SeaweedFS): http://localhost:8333 (access key `paircode`, secret `paircode-secret`)

Without Docker for the apps (Node 24, pnpm 10):

```sh
pnpm install
cp .env.example .env    # point DATABASE_URL at your Postgres
pnpm db:deploy          # apply migrations
pnpm dev                # web on :3000, sync on :4000
```

## Scripts

| Command                                      | What it does                                     |
| -------------------------------------------- | ------------------------------------------------ |
| `pnpm dev`                                   | Run web and sync in watch mode                   |
| `pnpm build`                                 | Build all packages and apps                      |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | Checks run in CI                                 |
| `pnpm e2e` / `pnpm load`                     | Placeholders until Phases 3 and 4                |
| `pnpm db:migrate`                            | Create a new migration from schema changes (dev) |

## Layout

```
apps/web          Next.js app (UI + REST route handlers)
apps/sync         WebSocket sync server
packages/protocol Shared room names, wire messages, awareness types, limits
packages/editor   Monaco + Yjs binding and live cursors
packages/db       Prisma schema, migrations, client
infra/docker      Multi-target Dockerfile
docs/             Spec and ADRs
```
