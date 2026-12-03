# PairLive: Real-Time Collaborative Code Editor

Dec 1, 2026 · @Ahmed

## Overview and how to use this spec

PairLive is a browser-based code editor where 2 to 10 developers open the same project and edit it together in real time. Everyone sees each other's cursors and keystrokes in under 100 ms (same region), and can switch to "follow mode" to see exactly what a teammate is looking at. Edits never conflict because the documents are CRDTs.

**Why it feels instant when screen sharing doesn't.** Screen sharing in Teams sends video of someone else's screen, and only one person controls it. PairLive sends only the edit itself: typing one character sends a few dozen bytes, and each person edits their own local copy, so their own typing has zero delay. Remote edits arrive in one network round trip.

**Positioning.** Microsoft's VS Code Live Share does real-time co-editing, but it is now in [maintenance mode with no new features planned](https://learn.microsoft.com/en-us/visualstudio/liveshare/use/vscode). PairLive differs by being browser-first (nothing to install, join by link), persistent (the project and its history live on the server, not on the host's laptop), and self-hostable. As a portfolio piece, the point is to show you can build and scale a real-time distributed system, not to replace Live Share.

**How to use this document with Claude Code**

1. Export this doc as Markdown and save it as `docs/SPEC.md` in a new, empty Git repository.
2. Start Claude Code in that folder and paste the kickoff prompt from the last section.
3. Build one phase at a time. Ask Claude Code to plan before coding, and do not continue until the phase's acceptance criteria pass.
4. Record major decisions (CRDT library, persistence model, scaling approach) as ADRs in `docs/adr/`.
5. Read and understand the sync-server code yourself; it is the core of every interview question about this project.

**Goals**

- Several people edit the same files at the same time with no lost edits and no lock-taking.
- Live cursors, selections and presence (who is here, which file they are in).
- Follow mode: open a teammate and see their file, cursor and scroll position as they move.
- Offline-tolerant: edits made during a short disconnect merge automatically on reconnect.
- Horizontally scalable sync servers, proven with load tests and published numbers.

**Non-goals for v1**

- Debugging, language servers and full IDE features.
- Video calls (voice is a stretch goal).
- Projects larger than 2,000 files or files larger than 2 MB.

## Features and user stories

The MVP is "open a shared project by link, edit the same files together, see each other live, and follow a teammate"; everything else builds on that.

| Feature | Phase | What the user gets |
| --- | --- | --- |
| Projects and invite links | MVP | Create a project, invite by link with a role (editor or viewer) |
| File tree | MVP | Create, rename, move and delete files and folders; changes appear for everyone instantly |
| Real-time co-editing | MVP | Monaco editor (the editor inside VS Code); simultaneous edits merge without conflicts |
| Live cursors and selections | MVP | Each person's cursor and selection in their colour, with a name label |
| Presence | MVP | Avatars of who is online, which file each person has open, and a "typing" indicator |
| Follow mode | MVP | Click a teammate to follow them: your editor switches to their file and scrolls with their viewport; any keypress or scroll of your own stops following |
| "Bring everyone here" | MVP | Ask everyone in the room to follow you (for explaining code) |
| Reconnect and offline merge | MVP | Edits made while disconnected merge when the connection returns |
| Per-user undo | MVP | Ctrl+Z undoes only your own edits, never a teammate's |
| Version history | v1 | Automatic snapshots; browse and restore any version, with a diff view |
| Line comments and room chat | v1 | Comment threads on lines that stay attached as code moves; a simple chat panel |
| GitHub import and export | v1 | Start a project from a public repo; download as zip; push to a branch (v2) |
| Shared terminal and "Run" | v2 | Run the project in a sandboxed container; output streams to everyone; one "driver" types at a time |
| VS Code extension | v2 | Join a PairLive room from desktop VS Code, with remote cursors shown as decorations |
| Voice | v2 | Push-to-talk voice for up to 4 people over WebRTC |

**User stories**

- As a developer pairing remotely, I send my colleague a link; they open it in the browser and within 3 seconds are editing the same file as me.
- As a developer, I click my colleague's avatar and my editor jumps to the file and line they are on, and keeps following as they navigate.
- As two developers editing the same function at the same moment, neither of us loses any characters, and both see the same final text.
- As a developer on a flaky connection, I keep typing during a 20-second drop and my edits appear for everyone when I reconnect.
- As a team lead in a code review, I press "Bring everyone here" so the whole team follows me through the code.
- As a project owner, I give a reviewer view-only access; they can follow and comment but the server rejects any edit from them.

## Architecture and sync model

Every person edits a full local copy of the document, so their own typing is instant; small binary updates travel over a WebSocket to a stateless sync server, which relays them to everyone else in the room, across servers through Redis.

&#91;embedded content: PairLive architecture · 2 clients on 2 sync servers\]

Ana and Omar can land on different sync servers and still see each other in real time, because each server republishes updates through Redis. Only the server holding a room's Redis lock writes it to Postgres.

**What happens when Ana presses a key**

1. Monaco changes her editor; `y-monaco` turns the change into a Yjs operation on her local `Y.Doc` (her screen has already updated).
2. Her client encodes a binary update (typically under 50 bytes) and sends it over the WebSocket, batching anything typed in the same 16 ms frame.
3. Sync server 1 checks she may edit this room, applies the update to its in-memory copy, sends it to its other clients in the room and publishes it to Redis.
4. Sync server 2 receives it from Redis, applies it, and sends it to Omar.
5. Omar's client applies it; Yjs merges it with anything Omar typed meanwhile, and `y-monaco` updates his editor without moving his cursor.
6. Separately, the persistence owner appends the update to the Postgres log within 500 ms.

| Component | Responsibility | Built with |
| --- | --- | --- |
| Browser client | Editor, local Yjs documents, IndexedDB cache, presence UI, follow mode | Next.js, Monaco, Yjs |
| Sync server | WebSocket rooms, JWT auth and roles, Yjs sync and awareness protocol, limits, persistence | Node.js, ws, y-protocols |
| Redis | Cross-instance pub/sub for updates and awareness, persistence locks | Redis |
| Web app + API | Sign-in, projects, members, invites, history, comments, issuing WebSocket JWTs | Next.js route handlers, Prisma |
| PostgreSQL | Users, projects, Yjs update log and snapshots, comments | PostgreSQL |
| Object storage | Large snapshots and zip exports | S3-compatible (R2, MinIO) |
| Runner (v2) | Sandboxed code execution and shared terminal | Docker |

## Tech stack

TypeScript end to end, with Yjs as the CRDT engine and a sync server you write yourself on top of the Yjs protocol. Use the latest stable versions at build time.

| Layer | Choice | Why |
| --- | --- | --- |
| Monorepo | pnpm workspaces + Turborepo | Shared protocol types between client and server; fast cached builds |
| Web app | Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui | In-demand React stack; landing, dashboard and project pages |
| Editor | Monaco Editor + `y-monaco` binding | Same editor as VS Code; the binding maps Monaco edits to Yjs and back |
| CRDT | Yjs (`Y.Doc`, `Y.Text`, `Y.Map`, `Y.UndoManager`) | Most widely used CRDT library, fast, with awareness (presence) built in |
| Client transport | `y-websocket` provider, then a custom provider if needed; `y-indexeddb` for local persistence | Reconnects, syncs state vectors; IndexedDB makes reloads instant and enables offline edits |
| Sync server | Node.js + TypeScript, `ws`, `y-protocols` (sync + awareness) | You implement rooms, auth, fan-out and persistence yourself; this is the part interviewers ask about. Hocuspocus is the fallback if time runs short |
| Cross-instance fan-out | Redis pub/sub (+ Redis for locks and presence counts) | Lets any sync server host any room; standard pattern for scaling WebSockets |
| REST API | Next.js route handlers (or Fastify if you prefer a separate service) | Auth, projects, members, invites, history, comments |
| Database | PostgreSQL + Prisma | Projects, members, files, document snapshots and update logs (as `bytea`) |
| Object storage | S3-compatible (Cloudflare R2 or MinIO locally) | Large snapshots and zip exports |
| Auth | Auth.js with GitHub OAuth; short-lived JWT for WebSocket connections | Developers already have GitHub; the JWT keeps the sync server stateless |
| Observability | OpenTelemetry, Prometheus metrics, Grafana dashboards, pino logs | Shows you can measure latency and load, not just claim it |
| Testing | Vitest, fast-check (property tests), Playwright, k6 (WebSocket load tests) | Convergence, end-to-end and load testing |
| Infrastructure | Docker, Docker Compose locally; Kubernetes (k3s or a managed cluster) with a Helm chart, or Fly.io for a simpler start | Kubernetes with autoscaling by connection count is a strong DevOps signal |
| Run sandbox (v2) | Docker containers with no network, CPU and memory limits, timeouts; xterm.js in the browser | Safe shared terminal |

## CRDT, presence and follow mode

Each file is its own Yjs document, the project's file tree is one more Yjs document, and presence travels on a separate ephemeral "awareness" channel that is never stored.

**Why a CRDT (and not OT or locking)**

- Operational Transformation (Google Docs' original approach) needs a central server to transform every edit; it is hard to get right.
- A CRDT (conflict-free replicated data type) gives every character a unique, ordered identity, so any two replicas that receive the same edits, in any order, end up identical. The server just relays and stores updates.
- Locking ("only one person edits a file") is what you are trying to escape.

**Document layout**

- `project:{projectId}`: a `Y.Doc` with `Y.Map` `files` (fileId → `{path, isDir, createdBy, createdAt}`). Renames and moves change `path` only; the file's content document is untouched.
- `file:{fileId}`: one `Y.Doc` per file holding `Y.Text` `content`, loaded only when someone opens the file (lazy loading keeps memory low).
- Room name = document name. A client joins the project room on load and one file room per open tab.

**Awareness state** (one per client in the project room, about 10 times per second at most):

```ts
type Awareness = {
  user: { id: string; name: string; avatarUrl: string; color: string };
  activeFileId: string | null;
  cursor: { anchor: RelativePosition; head: RelativePosition } | null; // Yjs relative positions
  viewport: { firstLine: number; lastLine: number } | null;
  following: string | null;   // userId being followed
  typingUntil: number | null; // epoch ms
};
```

- Cursors use Yjs relative positions, so they stay attached to the right character while others type above them.
- Clients throttle awareness updates to 50 ms and cursor-only changes are coalesced.
- When a socket closes, the server broadcasts the removal so ghost cursors disappear within 2 seconds.

**Follow mode**

1. Clicking a teammate's avatar sets `following = theirId` in your awareness.
2. Whenever their `activeFileId` changes, your client opens that file; whenever their `viewport` changes, your editor scrolls to match (centred, smooth).
3. Their cursor is highlighted with a pulsing label so you can find it.
4. Any local keypress, click or scroll sets `following = null` and shows a "Stopped following" toast with a one-click resume.
5. "Bring everyone here" broadcasts a stateless message on the project room; each client shows "Ana wants you to follow" with Accept and Ignore.

**Undo**: one `Y.UndoManager` per open file with `trackedOrigins` set to the local client's origin only, so undo reverts your edits and never a teammate's.

**Viewer role**: the server drops any document update from a viewer's connection (and closes it after repeated attempts); viewers still send awareness so others see them.

## Data model and persistence

Postgres stores users, projects and permissions as normal rows, and stores document content as Yjs binary updates: an append-only log that is regularly compacted into snapshots.

```prisma
model User {
  id        String   @id @default(cuid())
  githubId  Int      @unique
  name      String
  avatarUrl String?
  color     String   // assigned cursor colour
  members   ProjectMember[]
}

model Project {
  id        String   @id @default(cuid())
  name      String
  ownerId   String
  createdAt DateTime @default(now())
  members   ProjectMember[]
  invites   Invite[]
}

model ProjectMember {
  projectId String
  userId    String
  role      Role     // OWNER | EDITOR | VIEWER
  @@id([projectId, userId])
}

model Invite {
  token     String   @id
  projectId String
  role      Role
  expiresAt DateTime
  maxUses   Int?
  uses      Int      @default(0)
}

model DocUpdate {          // append-only log of Yjs updates
  id        BigInt   @id @default(autoincrement())
  docName   String   // 'project:{id}' or 'file:{id}'
  update    Bytes
  createdAt DateTime @default(now())
  @@index([docName, id])
}

model DocSnapshot {        // compacted full state
  id          BigInt   @id @default(autoincrement())
  docName     String
  state       Bytes    // Y.encodeStateAsUpdate
  stateVector Bytes
  lastUpdateId BigInt  // log entries up to here are included
  label       String?  // named version, e.g. 'before refactor'
  createdAt   DateTime @default(now())
  @@index([docName, createdAt])
}

model Comment {
  id        String   @id @default(cuid())
  fileId    String
  anchor    Bytes    // Yjs RelativePosition, so the comment follows the code
  authorId  String
  body      String
  parentId  String?
  resolved  Boolean  @default(false)
  createdAt DateTime @default(now())
}
```

**Persistence rules**

- **Write path:** the server buffers incoming updates per document and flushes them to `DocUpdate` every 500 ms (or 100 updates), merged with `Y.mergeUpdates`. A crash loses at most 500 ms of edits on the server, and clients re-send anything missing on reconnect, so nothing is actually lost.
- **Load path:** latest snapshot + all later log rows, applied in order.
- **Compaction:** when a document has more than 500 log rows or 10 minutes have passed since the last snapshot, write a new snapshot and delete the log rows it covers (keep labelled snapshots forever, others for 30 days).
- **Single writer:** only the instance holding the Redis lock `persist:{docName}` (SET NX with a 10-second TTL, renewed while active) writes to Postgres, so updates are never stored twice.
- **Version history:** list snapshots; "restore" applies the difference as a new update, so restoring is itself undoable and syncs to everyone.
- **Unloading:** a document with no connections for 60 seconds is flushed, snapshotted and removed from memory.

## Scaling, latency and reliability

The target is a remote keystroke on screen in under 100 ms p95 within one region, with any number of stateless sync servers behind a load balancer and Redis carrying updates between them.

**Latency budget (same region, p95)**

| Stage | Budget |
| --- | --- |
| Local keystroke to local screen | 0 ms (applied locally first) |
| Client batching of updates | up to 16 ms (one animation frame) |
| Network, client to server | 20 to 40 ms |
| Server apply + fan-out (same instance or via Redis) | under 5 ms |
| Network, server to other client | 20 to 40 ms |
| Remote apply + render | under 16 ms |
| **Total** | **under 100 ms** |

**Horizontal scaling**

1. Any instance can host any room; no sticky sessions needed.
2. When a client sends an update, the instance applies it to its in-memory `Y.Doc`, broadcasts it to its own local clients, and publishes it to Redis channel `doc:{docName}` with its instance id.
3. Every other instance that has clients in that room is subscribed, applies the update and broadcasts to its local clients; it ignores messages carrying its own instance id.
4. Awareness goes through channel `aw:{docName}` the same way.
5. When an instance loads a document that another instance already has in memory, it loads from Postgres and then catches up through the normal Yjs sync handshake (state vectors), so instances converge even if a Redis message is missed.

**Reliability rules**

- Heartbeat: ping every 25 s, drop connections after 2 missed pongs.
- Client reconnect: exponential backoff from 500 ms to 10 s with jitter; on reconnect the Yjs handshake sends only the missing updates.
- Backpressure: if a socket's send buffer exceeds 1 MB, drop awareness messages for it (they are ephemeral) but never document updates; close the socket if the buffer exceeds 8 MB.
- Limits: 50 updates per second per connection, 2 MB per document, 10 editors per room by default.
- Graceful shutdown on deploy: stop accepting connections, flush all documents, then close sockets with a "reconnect" code so clients move to another instance immediately.

**Metrics to export (Prometheus)**

- `ws_connections`, `rooms_loaded`, `docs_in_memory_bytes`
- `update_fanout_seconds` histogram (receive to last local send)
- `e2e_latency_seconds` histogram, measured by test clients that stamp updates and time their arrival elsewhere
- `redis_publish_errors_total`, `persist_flush_seconds`

**Load test (k6 or Artillery), with results published in the README**

- 1,000 concurrent simulated clients in 100 rooms, each typing 5 characters per second, against 1, 2 and 4 sync instances.
- Report p50/p95/p99 end-to-end latency, CPU and memory per instance, and the connection count at which p95 passes 100 ms.
- Chaos test: kill one instance mid-test; clients must reconnect within 5 s and the final text in every room must match across all clients.

## Stretch features: run code, VS Code extension, voice

These come after the core is solid and measured; each is a self-contained module so an unfinished one never blocks shipping.

**Shared terminal and Run (v2)**

- A separate `runner` service starts one Docker container per project session from a language image (Node, Python, Go), with the project files mounted read-only and copied in.
- Limits: no network by default, 1 CPU, 512 MB RAM, 60-second run timeout, 15 minutes idle, non-root user, read-only root filesystem.
- The browser uses xterm.js; terminal output is broadcast to everyone in the room through the sync server.
- Only the current "driver" can type in the terminal; anyone can request control and the driver accepts. This avoids two people typing commands at once.
- Never run containers on the same host as the sync servers in production.

**VS Code extension (v2)**

- The extension signs in through the browser (OAuth device flow), lists your projects, and opens a room as a virtual file system (`pairlive://project/path`) using VS Code's `FileSystemProvider` API.
- It binds each open `TextDocument` to its `Y.Text`: local edits from `onDidChangeTextDocument` become Yjs operations; remote Yjs updates become `WorkspaceEdit`s tagged with a remote origin so they are not echoed back.
- Remote cursors are drawn with `TextEditorDecorationType` in each user's colour; follow mode uses `revealRange`.
- This is the hardest stretch goal because two editor models must stay in sync; keep it to text files and cursors only.

**Voice (v2)**

- Peer-to-peer WebRTC audio for up to 4 people, using the existing WebSocket connection for signalling and a public STUN server (add a TURN server for strict networks).
- Push-to-talk by default; a speaking indicator appears on the avatar.

## Repo structure, testing, deployment and security

A pnpm monorepo keeps the web app, the sync server and the shared protocol code together, with tests at three levels: CRDT convergence, end-to-end browsers, and load.

```
pairlive/
├─ apps/
│  ├─ web/                     # Next.js: pages, REST route handlers, Prisma client
│  ├─ sync/                    # Node WebSocket server
│  │  ├─ src/{server.ts,rooms.ts,auth.ts,redis-bridge.ts,persistence.ts,limits.ts,metrics.ts}
│  │  └─ test/
│  ├─ runner/                  # v2 sandbox service
│  └─ vscode-extension/        # v2
├─ packages/
│  ├─ protocol/                # message types, room naming, awareness types
│  ├─ editor/                  # Monaco + Yjs binding, cursor rendering, follow mode
│  └─ db/                      # Prisma schema and migrations
├─ load-tests/                 # k6 scripts and result notes
├─ infra/{docker,helm,grafana}/
├─ docs/{SPEC.md,adr/,results.md}
├─ docker-compose.yml          # postgres, redis, minio, web, 2 sync instances, prometheus, grafana
├─ .github/workflows/{ci.yml,deploy.yml}
└─ CLAUDE.md
```

**Testing**

- **Convergence (property-based):** with fast-check, simulate 3 clients making random inserts and deletes while delivering updates in random orders, with random delays and duplicates. Assert all replicas end with identical text. Run 1,000 cases in CI.
- **Sync server unit and integration:** auth rejection, viewer edits rejected, persistence flush and reload, compaction keeps content identical, Redis bridge between two in-process instances.
- **End-to-end (Playwright):** two browser contexts open the same file; one types, the other sees it within 500 ms in CI; follow mode switches files; offline typing merges after reconnect (Playwright can set the context offline).
- **Load and chaos:** the k6 scenario from the scaling section, run manually and on a weekly CI schedule against staging.

**CI/CD**

- `ci.yml`: lint, typecheck, unit, property and integration tests (Postgres and Redis as service containers), Playwright, Docker builds.
- `deploy.yml` on `main`: run Prisma migrations, build images, deploy with Helm (or `fly deploy`), then a smoke test that connects two WebSocket clients.

**Deployment**

- Local: `docker compose up` runs everything including two sync instances behind an nginx proxy, so cross-instance sync is tested from day one.
- Production option A (simpler): Fly.io for web and sync, Neon Postgres, Upstash Redis, R2.
- Production option B (stronger DevOps signal): a small Kubernetes cluster with a Helm chart, an ingress that supports WebSockets, and a HorizontalPodAutoscaler scaling sync pods on a custom metric (connections per pod, target 500).

**Security**

- WebSocket connections authenticate with a 5-minute JWT obtained from the web app; the server checks membership and role for every room it joins.
- Viewer updates are rejected server-side; the client UI is not trusted.
- File paths are validated (no `..`, no absolute paths, max length) and file names are escaped when rendered.
- Rate and size limits per connection (see scaling); invite tokens are random, expiring and revocable.
- WSS and HTTPS only; CORS and WebSocket `Origin` checks restricted to the app's domain.
- The runner sandbox (v2) is isolated as described and never receives secrets.

## Phased plan

Seven core phases over about 8 weeks part-time, plus optional stretch phases; each ends with a demo and acceptance criteria that must pass before moving on.

### Phase 0: Scaffold (2 to 3 days)

- [ ] pnpm + Turborepo monorepo, Next.js app, empty sync server, shared `protocol` package
- [ ] Docker Compose with Postgres, Redis, MinIO; Prisma schema and first migration
- [ ] CI with lint, typecheck and empty test suites; `CLAUDE.md`

Acceptance: `docker compose up` starts everything; CI is green.

### Phase 1: Two people, one file (week 1)

- [ ] Monaco + Yjs + `y-monaco` on a single hard-coded document
- [ ] Minimal sync server using `y-protocols` (sync + awareness), in-memory only
- [ ] Live cursors and selections with names and colours
- [ ] Property-based convergence test

Acceptance: two browser windows edit the same file at once with no lost characters; cursors render in the right place; convergence test passes 1,000 cases.

### Phase 2: Auth, rooms and persistence (week 2)

- [ ] GitHub sign-in, projects, members, invite links, roles
- [ ] JWT-authenticated WebSocket rooms; viewer edits rejected
- [ ] Update log + snapshots + compaction; `y-indexeddb` on the client

Acceptance: restarting the sync server loses no content; a viewer cannot change text even with a modified client; reload shows content instantly from IndexedDB.

### Phase 3: Projects, presence and follow mode (week 3 to 4)

- [ ] Project document with file tree; lazy-loaded file documents; tabs
- [ ] Presence bar, "who is in which file", typing indicator
- [ ] Follow mode and "Bring everyone here"; per-user undo
- [ ] Playwright tests for co-editing, follow mode and offline merge

Acceptance: following a teammate switches files and scrolls with them; 20 seconds of offline typing merges correctly; undo never touches a teammate's edits.

### Phase 4: Scale and measure (week 4 to 5)

- [ ] Redis bridge, persistence lock, graceful shutdown, limits and backpressure
- [ ] Prometheus metrics and a Grafana dashboard
- [ ] k6 load test at 1, 2 and 4 instances; chaos test; results in `docs/results.md`

Acceptance: two users on different instances see each other's edits; p95 end-to-end latency under 100 ms at the tested load; killing an instance loses no edits.

### Phase 5: Collaboration features (week 5 to 6)

- [ ] Version history with diff and restore; named snapshots
- [ ] Line comments anchored with relative positions; room chat
- [ ] Import a public GitHub repo; export as zip

Acceptance: a comment stays on the right line after 50 lines are inserted above it; restoring a version is visible to everyone and can be undone.

### Phase 6: Ship it (week 7 to 8)

- [ ] Production deploy (Fly.io or Kubernetes + Helm) with HTTPS/WSS
- [ ] README with architecture diagram, latency and load-test results, demo GIF and a 2-minute video
- [ ] Short blog post: "How I got remote keystrokes under 100 ms"

Acceptance: two people on different networks can pair through the live URL with no setup beyond signing in.

### Stretch phases (optional, in this order)

- [ ] Runner service with shared terminal and driver control
- [ ] VS Code extension (text and cursors only)
- [ ] Push-to-talk voice

## Portfolio presentation and Claude Code kickoff

Recruiters remember a live demo and hard numbers, so the README leads with a two-person GIF and the load-test table; the kickoff prompt below starts Claude Code on Phase 0.

**README must include**

- One-line pitch, live demo link, a GIF of two cursors typing in the same function, and a 2-minute video including follow mode.
- Architecture diagram and a plain-English "what happens when you press a key" walkthrough.
- Load-test results: p50/p95/p99 latency at 1, 2 and 4 instances, and the chaos-test outcome.
- "Why CRDTs" in five sentences, and the trade-offs you hit (memory per document, compaction, awareness flooding).
- How to run locally in one command.

**CV bullet template** (fill in your real numbers)

- Built PairLive, a real-time collaborative code editor (TypeScript, Yjs CRDTs, WebSockets, Redis pub/sub, PostgreSQL, Kubernetes) with live cursors and follow mode; p95 remote-keystroke latency of \_\_ ms at \_\_ concurrent users across \_\_ instances.
- Designed persistence with an append-only update log and snapshot compaction; property-based tests verify convergence over 1,000 randomized concurrent-edit scenarios.

**Suggested CLAUDE.md** (create it in Phase 0)

```markdown
# PairLive
Spec: docs/SPEC.md (source of truth). Decisions: docs/adr/.
## Commands
pnpm dev | pnpm test | pnpm lint | pnpm e2e | pnpm load
## Rules
- One phase at a time; plan first; stop at the phase's acceptance criteria.
- TypeScript strict, no `any`; shared types live in packages/protocol.
- The sync server must stay stateless apart from in-memory docs; anything durable goes to Postgres.
- Never trust the client: permissions and limits are enforced in apps/sync.
- Every sync-server change needs a test; keep the convergence property test green.
```

**Kickoff prompt to paste into Claude Code**

```text
Read docs/SPEC.md completely. We are building PairLive exactly as specified.

Start with Phase 0 only. First, give me a short plan listing the files you will create and any questions about the spec. Wait for my approval.

Then implement Phase 0, create CLAUDE.md from the spec's suggested version, and run the acceptance checks. Finish by showing me: what you built, the commands to run it, test results, and anything you changed from the spec and why.

Do not start Phase 1 until I say so. When we reach the sync server, explain how the Yjs sync handshake and awareness protocol work in our code so I can explain it in an interview.
```

For later phases, reuse the prompt with the phase number. If Claude Code runs out of context mid-phase, have it write `docs/progress.md` and resume from that.
