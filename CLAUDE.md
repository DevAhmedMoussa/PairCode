# PairCode

Spec: docs/SPEC.md (source of truth; it calls the product "PairLive", the project name is PairCode). Decisions: docs/adr/.

## Commands

pnpm dev | pnpm test | pnpm lint | pnpm e2e | pnpm load
Also: pnpm typecheck | pnpm build | pnpm format | pnpm db:migrate | pnpm db:deploy | docker compose up --build

## Rules

- One phase at a time; plan first; stop at the phase's acceptance criteria.
- TypeScript strict, no `any`; shared types live in packages/protocol.
- The sync server must stay stateless apart from in-memory docs; anything durable goes to Postgres.
- Never trust the client: permissions and limits are enforced in apps/sync.
- Every sync-server change needs a test; keep the convergence property test green.

## Layout

- apps/web: Next.js (App Router, Tailwind v4, shadcn/ui). apps/sync: Node `ws` server.
- packages/protocol: room names, wire message types, awareness types, limits. packages/db: Prisma 7 schema, migrations, client (`createPrismaClient`).
- packages/editor: Monaco <-> Yjs binding (y-monaco for text, our own cursor layer). apps/sync/src/rooms.ts is the sync core; docs/sync-protocol.md explains it.
- Prisma 7: the DB URL lives in packages/db/prisma.config.ts, not schema.prisma; the client needs the `@prisma/adapter-pg` adapter.
- Workspace packages build to dist/; turbo builds dependencies first.
- Server code (route handlers, auth, lib/server) must never import @paircode/editor: y-monaco touches `window` at import. Shared constants go in packages/protocol.
- Monaco models must use LF line endings (Yjs offsets assume it). y-monaco needs the alias in apps/web/next.config.ts (ADR 0002).
- Only one copy of `yjs` may be installed; check with `pnpm why yjs` after adding packages.
- One root `.env` (copy `.env.example`) drives local dev. Compose Postgres is on host port 5433.
- Integration tests need `TEST_DATABASE_URL` (CI sets it); env vars a turbo task needs must be listed in turbo.json (strict env mode).
- Sync auth: token = identity + project; role always read from Postgres at join. See docs/adr/0003.
- Web business rules live in apps/web/lib/server/projects.ts (route handlers stay thin) and are tested against Postgres.
- Rooms: `project:{id}` = file tree (`Y.Map "files"`, validated by apps/sync/src/project-guard.ts) + all presence; `file:{id}` = text only, joined per open tab. New files are registered over REST before entering the tree (ADR 0004).
- Multi-instance (ADR 0005): apps/sync/src/redis-bridge.ts (`doc:`/`aw:` channels, hello catch-up), `persist:{doc}` lease in persistence.ts, limits in limits.ts, metrics on SYNC_METRICS_PORT (9464). Tests use MemoryHub/MemoryLocks; real Redis only with `TEST_REDIS_URL`.
- Phase 5 (ADR 0006): comments, chat and named versions live in Postgres (apps/web/lib/server/collab.ts); clients nudge each other with a content-free `refresh` room broadcast. Restore = `restoreText` diff applied with the tab's binding as origin (undoable). Snapshots are always loaded by highest `lastUpdateId`, in both sync and web.
- Deploy (ADR 0007): render.yaml + infra/render/*.Dockerfile (Render can't pick a --target). Sync URL is runtime config (`SYNC_PUBLIC_URL`, returned with the ws-token); sync enforces `SYNC_ALLOWED_ORIGINS`; sync runs `prisma migrate deploy` at start.
- Runner + diagnostics (ADR 0008): user code runs only in the browser, in a sandbox iframe (opaque origin, CSP from apps/web/lib/server/runner-csp.ts) + one Web Worker per run (apps/web/public/runner/). Never run user code on the server. Python = Pyodide (pinned CDN path) + vendored pyflakes wheel; TS/JS diagnostics = Monaco's TS worker (lib/monaco/setup.ts). The web images must copy apps/web/public.
- GitHub (ADR 0009): apps/web/lib/server/github.ts. "Connect GitHub" is a separate OAuth grant (`repo` scope), token sealed with lib/server/secret-box.ts; push = Git Data API commit of saved files (only changed files; deletes only `syncedPaths`; refused while GitHub has unpulled commits); pull = server returns changes, client applies live (`applyRemote`), then confirms. Tests use test/fake-github.ts.
- Themes (dark / bright / focus): tokens on `<html data-theme>` in apps/web/app/globals.css, chosen in Settings and stored in the `pc_theme` cookie (lib/theme.ts), so the root layout renders it with no flash. Use theme classes (`neutral-*`, `ink`, `night-2`, `lagoon`, `bg-hl/[…]` for overlays), never `white/`, hex colours or `bg-white`. Monaco themes are `paircode-{theme}` in lib/monaco/setup.ts.
- Playwright output goes to the OS temp dir: anything written under apps/web makes the Next dev server reload the page.
- Don't `pnpm add` while the web dev server runs: pnpm may relink `next` and Turbopack then needs `apps/web/.next` cleared.
