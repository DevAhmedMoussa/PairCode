# ADR 0003: Authentication, authorisation and persistence

Date: 2026-12-06 · Status: accepted

## Context

Phase 2: GitHub sign-in, projects with roles and invite links, authenticated WebSocket rooms that reject viewer edits, and durable documents (update log, snapshots, compaction) plus a client-side cache.

## Decisions

**Sign-in: Auth.js v5 (beta) with GitHub, cookie-based (JWT) sessions.** v5 is the App Router version and the one its docs recommend; npm still labels it beta. Sessions live in an encrypted cookie, so there are no session tables; the `User` row is upserted by `githubId` on sign-in.

**Dev-only test login.** A Credentials provider signs in as fixed users (Ana, Omar, Vera, with negative `githubId`s so they can never clash with GitHub). It exists only when `AUTH_DEV_LOGIN=true`, and the app throws at startup if that is combined with `NODE_ENV=production`. The Docker image runs in production mode, so it never has the dev login.

**WebSocket tokens carry identity, not permissions.** The web app signs a 5-minute HS256 token (`jose`, shared `SYNC_JWT_SECRET`) with the user id, project id and display identity. On every join the sync server:

1. verifies the token (signature, expiry, issuer, audience; algorithm pinned to HS256);
2. checks that the document exists **and** belongs to the token's project;
3. reads the user's **current** role from Postgres.

So removing or demoting someone takes effect on their next connection, and an old token can't grant a role. The client refreshes its token every 4 minutes and on a `4001` close; `4003` stops reconnecting.

**`Document` table (an addition to the spec's model).** One row per Yjs document, with its owning project. Without it the server can't tell which project `file:{id}` belongs to, and any valid token could create unlimited rooms. Logs and snapshots reference it, so deleting a project cascades.

**Viewers can't edit, enforced on the server.** Sync messages from viewers are never applied. The subtlety: every client's handshake step 2 includes its whole delete set, so a viewer's harmless step 2 is usually non-empty. `wouldChange()` tests an update against a throwaway copy (state vector plus delete-set snapshot) and counts only real changes; 3 attempts close the socket with `4003`. Viewers still send awareness.

**The server sets awareness identity.** The `user` field of every awareness state is overwritten with the token's identity, and a connection can't write awareness for a client id owned by another user. A reconnecting tab may take over its own id from its stale socket.

**Persistence (spec rules).**

- Updates are buffered per document and written as one `Y.mergeUpdates` row every 500 ms or 100 updates.
- A load is the latest snapshot plus the later rows.
- Compaction runs after 500 rows or 10 minutes: snapshot, delete the covered rows, and drop unlabelled snapshots older than 30 days (the newest is always kept).
- A document is unloaded after 60 s empty: flush, snapshot, destroy. A join during unloading waits for it, then loads fresh.
- Shutdown flushes before closing sockets and again after.
- A failed write keeps its updates for the next attempt.
- A snapshot may include updates not yet written to the log. They are written later with higher ids and re-applied idempotently on load.
- New projects get their welcome text as a server-written update, so two clients can't both seed it.

**Client cache.** `y-indexeddb` per document (`paircode:{room}`). Content shows before the network answers, and offline edits survive reloads. Signing out deletes these databases.

**Web API.** REST route handlers validated with zod. Business rules live in `lib/server/projects.ts` and are tested against Postgres. Non-members get 404 rather than 403, so project ids can't be probed. Mutating requests must carry our `Origin` (CSRF): it must match the host the browser addressed (`Host`, or `X-Forwarded-Host` behind a proxy) or `APP_ORIGIN`. `req.url` isn't used, because Next and proxies rewrite it. Accepting the last use of an invite is a conditional update, so concurrent accepts can't overshoot `maxUses`.

## Deferred

- **Redis lock for a single persistence writer:** Phase 4, with multiple instances. Until then there's one sync instance.
- **Closing live connections on demotion:** the role is checked at connect, so an open socket keeps its role until it reconnects (at most until the next network blip or token refresh failure). Phase 4 can push revocations through Redis.

## Local setup notes

- The compose Postgres is published on host port 5433, because a locally installed Postgres usually owns 5432.
- One root `.env` drives local development. `prisma.config.ts` loads it; the sync dev script uses `--env-file-if-exists`; the web `dev` script goes through `apps/web/scripts/next.mjs`. Loading it from `next.config.ts` doesn't work, because `@next/env` caches its first load (apps/web). `node --env-file` doesn't either: Next forwards node flags through `NODE_OPTIONS`, where that flag isn't allowed.
- Server code must not import `@paircode/editor` (y-monaco touches `window` at import). Shared constants such as `CURSOR_COLORS` live in `@paircode/protocol`.
- `allowedDevOrigins: ["127.0.0.1"]` lets a second tab on `127.0.0.1:3000` (separate cookies) act as another user in dev.
- Turborepo runs tasks in strict environment mode: `TEST_DATABASE_URL` must be listed in `turbo.json` or the database tests would skip silently.
