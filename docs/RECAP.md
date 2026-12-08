# PairCode: what has been built so far, explained from scratch

_Last updated 2026-12-08, after Phase 5. Written for someone who wasn't part of the build and may not know any of the technical terms. No prior knowledge assumed; every term is explained the first time it appears, and there is a glossary at the end._

---

## 1. What is PairCode?

PairCode is a **code editor that runs in a web browser and that several people can type into at the same time**, like Google Docs but for programming.

- Ana opens a project, sends Omar a link, and they both see the same files.
- When Ana types, Omar sees her letters appear within a fraction of a second, with a coloured cursor and her name on it.
- They can be in different files and see where each other is, "follow" each other around, and keep working even if their internet drops for a while.

The full wish list is in [docs/SPEC.md](SPEC.md). The spec calls the product "PairLive"; the project's name is PairCode. The spec splits the work into **phases** (stages), each with a clear "done when…" test called its **acceptance criteria**.

| Phase   | Name                                                            | Status                                                 |
| ------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| 0       | Scaffold (empty skeleton of the project)                        | ✅ done                                                |
| 1       | Two people, one file                                            | ✅ done                                                |
| 2       | Accounts, rooms and saving                                      | ✅ done                                                |
| 3       | Projects, presence and follow mode                              | ✅ done                                                |
| 4       | Scale and measure                                               | ✅ done; measurements in [docs/results.md](results.md) |
| 5       | Collaboration features (history, comments, chat, import/export) | ✅ done                                                |
| 6       | Ship it (put it on the internet, demo video)                    | ⏳ next                                                |
| Stretch | Run code together, VS Code extension, voice                     | optional                                               |

**One required phase is left: Phase 6.**

---

## 2. The big problem this project solves

Imagine Ana and Omar both have the line `hello` on screen.

- Ana adds `!` at the end, so her line becomes `hello!`.
- At the **same moment**, Omar adds `Oh ` at the start, so his becomes `Oh hello`.

Each change travels over the internet to the other person. If the computer handled this naively ("insert `!` at position 5"), Omar's copy would get it wrong: after his own edit, position 5 is in the middle of the word. Do that thousands of times a minute with several people and the copies drift apart. Everyone ends up looking at a different file, and nobody notices until work is lost.

PairCode solves this with a **CRDT** (Conflict-free Replicated Data Type), using a well-known library called **Yjs**.

> **CRDT, in one picture:** instead of saying "put `!` at position 5", the edit says "put `!` right after the letter `o` that Ana typed as her 5th keystroke". Every letter has a permanent, unique name. Positions change when people type; names never do. So every copy of the document can apply the edits in any order and still end up identical. That guarantee is called **convergence**.

This is the foundation everything else is built on. The project has an automated **property test** for it: the computer invents thousands of random editing scenarios and checks that every copy always ends up identical.

---

## 3. The moving parts (architecture)

```
   Ana's browser                                   Omar's browser
  ┌──────────────┐                                ┌──────────────┐
  │ Editor + its │                                │ Editor + its │
  │ own copy of  │                                │ own copy of  │
  │ the document │                                │ the document │
  └──────┬───────┘                                └──────▲───────┘
         │ tiny "edit" messages over a WebSocket          │
         ▼                                                │
  ┌──────────────┐   Redis (message relay between  ┌──────┴───────┐
  │ Sync server 1│ ◄──── sync servers) ──────────► │ Sync server 2│
  └──────┬───────┘                                 └──────────────┘
         │ saves edits
         ▼
  ┌──────────────┐        ┌──────────────────────────────┐
  │  PostgreSQL  │        │ Web app (Next.js): sign-in,  │
  │  (database)  │ ◄────► │ projects, invites, file list │
  └──────────────┘        └──────────────────────────────┘
```

- **The browser.** Each person's browser holds a **full copy** of every open file, so their own typing appears instantly, with no waiting for the internet. The editor is **Monaco**, the same editor component that powers VS Code.
- **WebSocket.** A connection that stays open between browser and server, so small messages can flow both ways instantly. A normal web page asks and waits for each answer instead.
- **The sync server** (`apps/sync`). Receives each edit, checks the sender is allowed to make it, applies it to its own copy, and forwards it to everyone else in the same **room**. A room is one shared document; each file is a room, and each project has one more room for its file list.
- **Redis.** A very fast message relay. When there are several sync servers (to handle more users), Ana might be connected to server 1 and Omar to server 2. Redis carries edits between the servers so they still see each other.
- **PostgreSQL** ("Postgres"). The database: users, projects, who may access what, and every edit ever made, so nothing is lost when everyone closes their browser.
- **The web app** (`apps/web`, built with **Next.js**). The pages you click through: sign in, list your projects, create one, invite people, and the editor page itself.

The code is one **monorepo**: one repository holding several related programs and shared libraries.

| Folder              | What lives there                                                           |
| ------------------- | -------------------------------------------------------------------------- |
| `apps/web`          | The website                                                                |
| `apps/sync`         | The sync server                                                            |
| `packages/protocol` | Rules both sides must agree on: message formats, limits, room names        |
| `packages/editor`   | Glue between the Monaco editor and Yjs, cursors, file tree logic, undo     |
| `packages/db`       | The database layout and access code (using **Prisma**, a database toolkit) |
| `load-tests`        | A robot that simulates hundreds of people typing, to measure speed         |
| `infra`             | Settings for Docker, nginx, Prometheus and Grafana (explained below)       |
| `docs`              | The spec, this recap, design decisions ("ADRs"), results                   |

---

## 4. What each phase delivered

### Phase 0: the skeleton

Built the empty structure, with every tool working before any real feature exists:

- The monorepo, with TypeScript in **strict** mode. TypeScript is JavaScript with types, which catches many mistakes before the code runs; strict mode means the escape hatch `any` is banned.
- A "hello" web app and an empty sync server.
- A database layout, plus **Docker Compose**: one command (`docker compose up`) starts Postgres, Redis, file storage, the web app and the sync server on your machine, each in its own isolated container.
- **CI** (Continuous Integration): every time code is pushed to GitHub, a robot runs all checks and tests automatically.

**Change from the spec:** the spec suggested MinIO for file storage, but MinIO stopped publishing free Docker images. We used SeaweedFS, which does the same job. Recorded in [ADR 0001](adr/0001-monorepo-and-stack.md). An **ADR** (Architecture Decision Record) is a short note explaining why a technical choice was made.

### Phase 1: two people, one file

The core magic, in its simplest form:

- **Live co-editing.** Two browsers edit one file, and each sees the other's typing.
- **The handshake.** When someone joins, their browser and the server compare notes ("here's a summary of what I have") and send each other only what's missing. This is the **Yjs sync handshake**. It is explained step by step in [docs/sync-protocol.md](sync-protocol.md), written so it can be explained in a job interview.
- **Live cursors** with names and colours. They stay attached to the right letter even while others type above them, because they use the same permanent letter names as the CRDT.
- **Awareness.** The name for "temporary presence info": where your cursor is, what you're looking at. It's shared live but never saved.
- **Tests.** The property test proving convergence, plus tests of the server's behaviour.

### Phase 2: accounts, rooms and saving

- **Sign in with GitHub.** For development and tests there is also a fake login with test users Ana, Omar and Vera; it is impossible to enable in production.
- **Projects with roles.** Owner, editor, or viewer (read-only). Owners invite people with expiring, revocable links.
- **Security: "never trust the client".** The browser gets a short-lived pass, a **token** (JWT) that proves who you are. The server checks the database every time you join a room to see what you're _currently_ allowed to do. A viewer who tries to send edits (by tampering with their browser) is ignored and then disconnected.
- **Saving.** Every edit is written to Postgres in small batches, twice a second. Periodically the whole document is saved as a **snapshot**, so loading doesn't replay millions of tiny edits.
- **Offline cache.** The browser also keeps a copy in its local storage (IndexedDB), so a page reload shows the file instantly, even offline.

### Phase 3: real projects, presence and follow mode

- **File tree and tabs.** A project now has many files and folders; you can create, rename, move (drag and drop) and delete them, and everyone sees the changes. A file's content is only loaded when someone opens it.
- **Presence bar.** Shows who is in the project, which file each person is in, and a "typing…" indicator.
- **Follow mode.** Click a teammate and your editor jumps to whatever file they open and scrolls along with them. It's useful for "let me show you something". Touching your keyboard or mouse stops following, and a "Resume" button appears.
- **"Bring everyone here".** One click asks everyone in the project to follow you.
- **Per-person undo.** Ctrl+Z undoes _your_ last change only, never a teammate's, even if your edits are interleaved with theirs.
- **Security for the file list.** The server checks every change to the file list (no weird paths like `../../secret`, no more than 2,000 files).
- **End-to-end tests with Playwright.** A tool that drives real browsers automatically: two fake people co-edit, follow each other, test undo, and one goes offline for 20 seconds while both keep typing. When they reconnect, both edits must merge correctly. **All 5 pass.**

Phase 3's acceptance criteria, all verified:

- following a teammate switches files and scrolls with them;
- 20 seconds of offline typing merges correctly;
- undo never touches a teammate's edits.

### Phase 4: scale and measure

The goal: prove it works with **many** users across **several** servers, and measure it.

- **Several sync servers working together** (the "Redis bridge"). Any server can host any room. Edits made on one server are announced through Redis to the others.
- **Catching up after missed messages.** Redis doesn't keep messages: if a server missed some (for example during a network blip), they'd be gone. So whenever a server joins a room, or reconnects to Redis, it does the same "compare notes" handshake with the other servers. Nothing stays missing.
- **One writer per document.** If two servers both saved the same document, edits would be stored twice. So a server must hold a **lock** in Redis (`persist:{document}`), like a talking stick, to write a document. The lock expires after 10 seconds unless it is renewed.
- **Surviving a crash.** If the server holding the lock dies, another server takes the lock and saves its whole copy, which includes anything the dead server hadn't saved yet. Tested: a crashed server loses no edits.
- **Graceful shutdown** (for updates and restarts). A server stopping on purpose:
  1. saves everything;
  2. tells browsers "reconnect elsewhere" (they move instantly);
  3. hands over its locks.
- **Limits**, so one person can't hurt everyone:
  - at most 50 edits per second per connection;
  - 2 MB per file;
  - 10 editors per room;
  - if someone's connection is too slow to keep up, their cursor updates are skipped first; edits are never skipped.
- **Monitoring.**
  - **Prometheus** collects numbers from each server every few seconds: connections, rooms, how long forwarding takes, save times, errors.
  - **Grafana** shows them as live charts.
  - Running `docker compose up` now starts two sync servers behind **nginx** (a "load balancer" that spreads users across servers), with Prometheus and Grafana included.
- **Load test.** The spec suggested a tool called k6, but k6 can't run Yjs. Faking the messages would only test the server's plumbing, not real editing. So we wrote our own robot (`load-tests/`). It simulates hundreds of people, each with a real document copy, typing 5 characters per second into shared files. It measures how long each keystroke takes to appear on everyone else's screen, then checks that:
  - every copy ended identical;
  - every typed character is present;
  - the database holds exactly the same text.
- **Chaos test.** The same robot kills one server mid-test without warning, then checks that everyone reconnected within 5 seconds and nothing was lost.

**A real performance finding.** The first measurements showed the servers maxing out their CPU at only about 200 users. Profiling showed most of the time went to sending network messages _one at a time_: every keystroke becomes a separate message to each of the other 9 people in the room.

The fix was **write coalescing**: messages leaving for the same person during the same instant are bundled into one send. When things are quiet, nothing waits. When busy, sends are bundled automatically. Results on the same test:

- server CPU: 100% → 68%;
- slowest-5% delay (**p95**): 741 ms → 13 ms.

**The measured numbers** (details in [docs/results.md](results.md)):

- One sync server keeps the slowest-5% delay under 100 ms for about **600 people typing at once** (it measured 87 ms). Typical delay at that load: 15 ms.
- **Crash test:** with one of two servers killed without warning, all 200 affected people were reconnected within 1.7 seconds, and not a single keystroke was lost.
- The spec's big scenario, **1,000 people**, kept every copy correct, but the delays were around 1 second. That is the laptop running out of power: the simulated users alone used half of its processor and couldn't keep up with their own typing. Inside the server, forwarding a keystroke still took under half a millisecond. Measuring 1,000 people properly needs the simulated users on a separate computer, which is planned for Phase 6.

> **Reading latency numbers.** **Latency** is the delay between Ana pressing a key and the letter appearing on Omar's screen. **p50** is the typical delay (half of keystrokes are faster). **p95** means 95% of keystrokes are faster than this, so it describes the slow ones. The spec's target is **p95 under 100 ms**; anything under about 100 ms feels instant to people.

### Phase 5: collaboration features

The goal: the things teams do _around_ the code. Look back in time, discuss lines, chat, and move code in and out.

- **Version history** (the "History" panel).
  - The system already saved a full copy (a **snapshot**) of each file from time to time. These are now listed as versions, and you can also save a **named version** ("before refactor") whenever you like.
  - Clicking a version opens a **diff view**: the old version on the left, the file as it is now on the right, with changes highlighted.
  - **Restore** doesn't swap the file for the old copy. It works out the smallest set of deletions and insertions that turn today's text into the old text, and applies them as if you had typed them. Because it is an ordinary edit:
    - everyone sees it instantly;
    - **Ctrl+Z undoes it**, like your own typing;
    - if a teammate types during the restore, their text is kept.
- **Line comments** (the "Comments" panel, or Ctrl+Alt+M on a line). A small marker appears next to the line, threads can have replies, and they can be resolved.
  - The hard part: if someone adds 50 lines above, the commented line is now 50 lines lower. A comment that remembered "line 12" would point at the wrong line.
  - So a comment remembers **which character** starts its line, by that character's permanent id (the same trick live cursors use, see Phase 1). Wherever that character moves, the comment follows. A browser test checks exactly this: comment on a line, insert 50 lines above, and the comment is still on it, for both people.
- **Chat** per project, with an unread badge. Messages are saved in the database.
- **Live updates without storing anything new in the shared document.** Comments and chat live in the database. When someone adds one, their browser sends a tiny "something changed, refresh" signal through the sync server, and the others reload just that list.
- **Import from GitHub.** Paste a public repository link on the dashboard and get a new project with its files. Images and other binary files, huge files, and dependency folders such as `node_modules` are skipped, and you're told which. For safety, only `github.com` links are accepted, so nobody can make our server fetch other addresses.
- **Export** downloads the whole project as a zip file.

---

## 5. How we know it works

Every change is checked by:

| Check            | What it catches                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`      | Sloppy or risky code patterns                                                                                                                                                                                                         |
| `pnpm typecheck` | Type mistakes (TypeScript)                                                                                                                                                                                                            |
| `pnpm test`      | About 170 automated tests across the packages: convergence (including across two servers), security rules, saving and loading, limits, the Redis bridge (also against a real Redis), metrics, comments, versions, chat, import/export |
| `pnpm e2e`       | Real browsers doing real collaboration (8 scenarios, including the comment and restore acceptance tests)                                                                                                                              |
| `pnpm load`      | Speed and correctness under load, plus the chaos test                                                                                                                                                                                 |
| CI on GitHub     | Runs the above automatically on every push                                                                                                                                                                                            |

---

## 6. Changes from the spec, and why

Each one is written up in the ADRs in [docs/adr/](adr/):

- **SeaweedFS instead of MinIO.** MinIO stopped publishing free images.
- **An extra `Document` table** listing which project each shared document belongs to. Without it, anyone with a valid pass could create unlimited rooms. (ADR 0003)
- **New files are registered with the web app first**, then added to the file list. This keeps the protection above. (ADR 0004)
- **A new message type**, "broadcast", for "Bring everyone here". It's a one-off event, not something to store. (ADR 0004)
- **A home-made load-test robot instead of k6.** k6 can't run real collaborative documents. (ADR 0005)
- **The load test runs inside a Linux container.** Windows makes each network send unusually expensive and would distort the numbers. (ADR 0005)
- **The 10-editor limit is counted per server**, not across all servers. An exact global count would need extra bookkeeping in Redis that isn't worth it yet. (ADR 0005)
- **New disconnect codes:** 4010 "room full" (the spec didn't define one). There is also a "shutdown" signal that works on Windows, which has no standard stop signal for programs.
- **Chat is stored in the database, not in the shared document.** Otherwise the document would grow forever and hit its 2 MB limit. (ADR 0006)
- **Import only creates new projects.** Writing into a project that people are editing right now could be overwritten by the sync server. (ADR 0006)
- **Imported files are capped at 1 MB each** (the plan said 2 MB), so an imported file still has room to grow under the 2 MB limit. (ADR 0006)

---

## 7. What's next

Phase 5 is done; one phase is left.

**Phase 6: ship it**

- Put it on the internet with secure connections (HTTPS/WSS).
- A polished README with a diagram, the load-test numbers, a demo GIF and a 2-minute video.
- A short blog post about getting keystrokes under 100 ms.

Acceptance: two people on different networks can pair through the live site with nothing to install beyond signing in.

---

## 8. Glossary

| Term                      | Plain meaning                                                                  |
| ------------------------- | ------------------------------------------------------------------------------ |
| **Acceptance criteria**   | The concrete test that says a phase is done                                    |
| **ADR**                   | Architecture Decision Record: a short note on why a technical choice was made  |
| **Awareness**             | Live, temporary presence info (cursor, current file, typing). Never saved      |
| **CI**                    | A robot that runs all checks on every code push                                |
| **Anchor**                | What a comment holds on to: the permanent id of a character, not a line number |
| **Convergence**           | All copies of a document ending up identical, whatever order edits arrive in   |
| **CRDT**                  | A data structure that makes convergence automatic (we use the Yjs library)     |
| **Diff**                  | The differences between two versions of a text, highlighted                    |
| **Docker / container**    | A way to run a program in an isolated, reproducible box                        |
| **Docker Compose**        | Starts several containers together with one command                            |
| **Fan-out**               | Forwarding one incoming edit to everyone else in the room                      |
| **Grafana**               | Live charts of the numbers Prometheus collects                                 |
| **Handshake**             | Two sides comparing summaries and exchanging only what's missing               |
| **Instance**              | One running copy of the sync server; we can run several                        |
| **JWT / token**           | A short-lived, tamper-proof pass proving who you are                           |
| **Latency, p50, p95**     | Delay; typical delay; the delay that 95% of cases beat                         |
| **Load balancer (nginx)** | Spreads incoming users across several servers                                  |
| **Lock**                  | A "talking stick" so only one server saves a given document                    |
| **Monaco**                | The code editor component from VS Code, used in the browser                    |
| **Monorepo**              | One repository holding several related programs                                |
| **Next.js**               | The framework the website is built with                                        |
| **Persistence**           | Saving to the database so nothing is lost                                      |
| **Playwright**            | A tool that drives real browsers for automated tests                           |
| **PostgreSQL**            | The database                                                                   |
| **Prometheus**            | Collects performance numbers from the servers                                  |
| **Property test**         | A test where the computer invents thousands of random cases                    |
| **Redis**                 | A very fast message relay and lock keeper between servers                      |
| **Room**                  | One shared document plus everyone connected to it                              |
| **Snapshot**              | A saved copy of a whole document at a moment in time                           |
| **Sync server**           | The program that relays edits between people                                   |
| **TypeScript (strict)**   | JavaScript with types, with the loopholes turned off                           |
| **WebSocket**             | A connection that stays open so messages flow instantly both ways              |
| **Yjs**                   | The CRDT library at the heart of the editor                                    |
