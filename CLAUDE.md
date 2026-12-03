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
- packages/protocol: room names, awareness types, limits. packages/db: Prisma 7 schema, migrations, client (`createPrismaClient`).
- Prisma 7: the DB URL lives in packages/db/prisma.config.ts, not schema.prisma; the client needs the `@prisma/adapter-pg` adapter.
- Workspace packages build to dist/; turbo builds dependencies first.
