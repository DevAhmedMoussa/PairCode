# PairCode

**Live: [paircode-web.onrender.com](https://paircode-web.onrender.com)** · sign in with GitHub, create a project, send a friend the invite link, and type in the same file together.

**A place for beginners to learn to code together, the way real teams do.**

Most beginners learn alone: one person, one file, one tutorial. Real software is built by teams who share a codebase, split up work, review each other's changes and ship through Git. PairCode lets two or more beginners practise that from their first project, in the browser, with nothing to install.

- **Code in the same file at the same time.** See each other's cursors and typing, follow a friend to whatever they're looking at, and pair program the way professionals do.
- **Write in real languages and run them.** Python, JavaScript and TypeScript run with one click, and the editor underlines mistakes as you type, the way a professional editor does.
- **Learn Git without the setup.** Connect GitHub once and push or pull the whole project with a button: no terminal commands, no SSH keys, no installing Git. Because GitHub refuses a push while your friend's changes aren't pulled yet, beginners meet the real "pull before you push" habit early.
- **Practise teamwork, not just syntax.** Several people editing one project forces the real skills: agreeing a plan up front, dividing files and tasks, leaving line comments, reviewing what changed in the history view, and undoing only your own edits when something goes wrong.

When they move on to VS Code, Git and GitHub, beginners already know the workflow; only the tools change.

A browser-based, real-time collaborative code editor built on Yjs CRDTs. Spec: [docs/SPEC.md](docs/SPEC.md). Plain-language tour: [docs/RECAP.md](docs/RECAP.md). How keystrokes got under 100 ms: [the blog post](docs/blog/keystrokes-under-100ms.md).

![PairCode: a red squiggle from pyflakes, then a sandboxed run](docs/runner-demo.png)

> The live site runs on Render's free plan: after 15 minutes without visitors it sleeps, and the first visit takes about a minute to wake it.

## What it does

- **Edit together:** a shared file tree, tabs, live cursors with names, a presence bar with typing indicators, follow mode, "Bring everyone here", and undo that only undoes your own edits.
- **Works offline:** keep typing without a connection; edits merge when you're back.
- **Invite people safely:** owners create expiring, revocable invite links (or codes) for editors and viewers. The sync server checks your role in Postgres on every connection.
- **Review:** per-file version history with a diff view, named versions and undoable restore; line comments that stay on their line as code moves; a project chat.
- **Real editor feedback:** red squiggles from the TypeScript checker (TS and JS) and pyflakes (Python).
- **Run code safely:** ▶ Run executes Python, JavaScript and TypeScript in a sandbox in _your_ browser, never on the server ([why](docs/adr/0008-sandboxed-runner-and-diagnostics.md)).
- **GitHub push and pull:** connect GitHub from inside the app and push the project to a repository as one commit, or pull changes made on GitHub straight into everyone's open editors ([how](docs/adr/0009-github-push-and-pull.md)).
- **Bring code in and out:** import a public GitHub repository, upload files or folders, export a zip.
- **Three themes:** Dark, Bright, and a distraction-free Focus mode.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Each person's browser"]
    M[Monaco editor] <--> Y[Yjs document<br/>+ IndexedDB copy]
    R[Run sandbox<br/>iframe + Worker]
  end
  Y <-- "WebSocket: Yjs updates,<br/>cursors (awareness)" --> S1[Sync instance]
  Y <-- WebSocket --> S2[Sync instance]
  S1 <-- "doc: / aw: channels" --> RD[(Redis)]
  S2 <--> RD
  S1 -- "update log + snapshots<br/>(one writer per doc)" --> PG[(Postgres)]
  S2 --> PG
  M -- "REST: projects, invites,<br/>comments, versions" --> W[Next.js web app]
  W --> PG
  W -- "signed sync token" --> Y
```

- **Web (Next.js):** sign-in (GitHub), projects, invites, comments, chat, history. It issues a short-lived token naming the user and project; it never relays edits.
- **Sync (Node `ws`):** holds live documents in memory and relays Yjs updates between everyone in a room. Stateless apart from that: anything durable goes to Postgres. Several instances share rooms through Redis. Details: [docs/sync-protocol.md](docs/sync-protocol.md).
- **Deploy:** [render.yaml](render.yaml) (web, sync, Postgres). Decisions: [ADR 0007](docs/adr/0007-deploy-on-render.md).

### What happens when you press a key

1. Monaco changes the text; y-monaco turns that into a Yjs update of a few bytes ("insert `a` after character X of client Y").
2. The update goes over the WebSocket to the sync instance, which checks you're allowed to edit this file and applies it to its copy.
3. The instance forwards it to everyone else in the room (and through Redis to other instances). Frames for the same person in the same event-loop turn leave in one socket write.
4. Their browsers apply it. Because Yjs is a CRDT, everyone ends with the same text whatever order edits arrive in.
5. Twice a second the instance appends new updates to Postgres; every so often it writes a compact snapshot.

### Why CRDTs

Two people typing in the same line at the same time must end up with the same text, without a central server deciding the order of every keystroke. A CRDT (here Yjs) gives every character a unique identity, so concurrent edits merge the same way on every machine, including after minutes offline. That lets the server be a simple relay that can be restarted or scaled out. The costs we hit: documents remember deleted text (so we snapshot and compact), offsets must agree exactly (Monaco is forced to LF line endings), and permissions can't live in the data structure, so the server checks them on every message.

## Performance

Measured with a load driver that simulates rooms of 10 people each typing 5 characters a second (full method and caveats: [docs/results.md](docs/results.md)).

| Sync instances | Concurrent typists with p95 under 100 ms | p95 at that load |
| -------------- | ---------------------------------------- | ---------------- |
| 1              | 600                                      | 87 ms            |
| 2              | 500                                      | 52 ms            |
| 4              | 400                                      | 32 ms            |

All on one laptop, so more instances compete with the driver for the same CPU. The server's own forwarding time stayed at or under 0.5 ms p95. Killing an instance mid-test: all 200 of its clients reconnected within 1.7 s, and no edit was lost.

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
| `pnpm e2e`                                   | Playwright: co-editing, follow mode, undo, offline merge, comments, restore, chat, the code runner and its sandbox (needs Postgres; starts or reuses web and sync dev servers)           |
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
infra/docker      Multi-target Dockerfile (compose)
infra/render      Dockerfiles for Render (render.yaml at the root)
infra/nginx       Load balancer for the sync instances
infra/prometheus  Scrape config; infra/grafana: datasource + dashboard
docs/             Spec and ADRs
```
