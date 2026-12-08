# How PairCode syncs: the Yjs handshake and awareness, in our code

This walks through what happens on the wire and in [apps/sync/src/rooms.ts](../apps/sync/src/rooms.ts), the file every interview question about this project ends up in. Line numbers are as of Phase 1.

## The 30-second version

Every client holds a **full copy** of the document as a Yjs `Y.Doc`, so local typing applies instantly with no server round trip. Clients exchange small binary **updates**. Yjs is a CRDT: every character has a unique id `(clientID, clock)` and a defined position relative to its neighbours, so any replica that has received the same set of updates shows the same text, **whatever order they arrived in and however many duplicates there were**. The server is just another replica that relays updates. There is no locking and no transformation.

There are two channels on one WebSocket:

| Channel       | What it carries                                     | Stored?                |
| ------------- | --------------------------------------------------- | ---------------------- |
| **sync**      | Document updates (the CRDT)                         | Yes (from Phase 2)     |
| **awareness** | Presence: who's here, their cursor, name and colour | Never: it is ephemeral |

## Wire format

Every WebSocket message is binary: a varint message type, then a payload ([packages/protocol/src/messages.ts](../packages/protocol/src/messages.ts)). We use the standard y-websocket protocol, so the stock `y-websocket` client works against our server.

```
[0 sync]      [0 step1]  [state vector]       "here is what I have"
[0 sync]      [1 step2]  [update]             "here is everything you are missing"
[0 sync]      [2 update] [update]             "a new change just happened"
[1 awareness] [awareness update]              presence states (JSON inside)
[3 query-awareness]                           "send me everyone's presence"
```

## 1. The sync handshake: two state vectors cross

A **state vector** is a compact map `clientID → number of operations I have from that client`. Comparing two state vectors tells you exactly which operations the other side is missing, so the diff is computed rather than guessed.

When a socket connects ([connection.ts:42](../apps/sync/src/connection.ts) → `Room.join`, [rooms.ts:72](../apps/sync/src/rooms.ts)):

1. **Server → client: step 1.** `writeSyncStep1` ([rooms.ts:77](../apps/sync/src/rooms.ts)) sends the server's state vector. The server also sends the awareness states of everyone already in the room.
2. **Client → server: step 1.** On `open`, the y-websocket client sends _its_ state vector and its own awareness.
3. **Both sides answer the other's step 1 with step 2.** Step 2 is `Y.encodeStateAsUpdate(doc, theirStateVector)`: exactly the operations they lack. On the server, `readSyncMessage` ([rooms.ts:98](../apps/sync/src/rooms.ts)) reads a step 1 and writes the step 2 reply into `reply`, which we send back if it isn't empty.
4. When the client receives the server's step 2 it marks itself **synced**.

The handshake is symmetric: each side gets what it's missing, in one round trip.

- **Late joiner:** the client's vector is empty, so the server's step 2 is the whole document.
- **Reconnect after going offline:** the client's step 2 to the server contains exactly the edits made offline. This is why "keep typing during a 20-second drop" works with no special code. It's tested in [sync.test.ts](../apps/sync/test/sync.test.ts) ("merges edits made while a client was disconnected").
- **A lost message:** it doesn't matter. The next handshake (on reconnect) diffs state vectors and resends whatever is missing.

## 2. Live updates: relay to everyone except the author

After the handshake, each local edit produces an update that the client sends as `[sync][update]`.

1. `readSyncMessage(decoder, reply, this.doc, peer)` applies it to the server's replica. The fourth argument is the **transaction origin**: we pass the `peer` that sent it.
2. The server doc's `update` handler ([rooms.ts:44](../apps/sync/src/rooms.ts)) fires, re-encodes the update and sends it to **every peer except `origin`**, so the author doesn't get its own keystrokes echoed back. A unit test checks this ("does not echo a document update back to its author").

Why the server keeps its own `Y.Doc` replica rather than only forwarding bytes:

- It answers late joiners' step 1 without asking another client.
- It's what gets persisted in Phase 2 (append the updates, snapshot the doc).
- In Phase 4, two server instances that both hold a room catch up with each other by running the same state-vector handshake.

The cost is memory per open document, which is why rooms are unloaded after 60 s empty (`RoomManager`, [rooms.ts:136](../apps/sync/src/rooms.ts)).

Yjs makes the relay safe to get "wrong":

- **Duplicates** are ignored, because an operation with an id already present is skipped.
- **Out of order:** an update whose dependencies haven't arrived yet waits in a pending queue until they do.
- **Concurrent inserts at the same spot** are ordered deterministically (by client id), so every replica picks the same order. You saw `QZQZQZ…` interleave identically in both browser tabs.

## 3. Awareness: presence without storing anything

Awareness ([y-protocols/awareness](https://github.com/yjs/y-protocols)) is a tiny separate protocol, also last-writer-wins:

- Each client owns exactly one state, keyed by its `clientID`, with a clock that increases on every change. Our state is the spec's `Awareness` type ([packages/protocol/src/awareness.ts](../packages/protocol/src/awareness.ts)): user, active file, cursor, viewport, following and typing.
- An awareness update carries `(clientID, clock, JSON state)` for some clients. A receiver keeps a state only if its clock is newer than what it has.
- Clients **renew** their state every 15 s even if nothing changed. A state that isn't renewed for 30 s is considered dead and removed locally, a safety net if the server misses a disconnect.
- Setting a state to `null` means "I left".

What our server does ([rooms.ts:52](../apps/sync/src/rooms.ts)):

1. `applyAwarenessUpdate(this.awareness, update, peer)` applies it, again with the sending `peer` as the origin.
2. In the `update` handler we record **which clientIDs each socket owns** (`this.peers: Map<Peer, Set<number>>`). That ownership map is what makes cleanup possible.
3. We broadcast the update to **everyone, including the sender**. That is deliberate: the y-websocket client closes and reconnects if it receives nothing for 30 s. A browser can't see WebSocket ping frames, and someone alone in a room gets no traffic, so echoing their own 15 s renewal keeps their connection alive.
4. When a socket closes, `Room.leave` ([rooms.ts:118](../apps/sync/src/rooms.ts)) calls `removeAwarenessStates` for every clientID that socket owned ([rooms.ts:122](../apps/sync/src/rooms.ts)). That triggers the same handler, which broadcasts "these states are now null", so the cursor disappears for everyone immediately. The browser check measured 77 ms, against the spec's 2 s. It works even if the client crashed and never said goodbye (tested with `terminate()`).

The server calls `setLocalState(null)` on its own awareness ([rooms.ts:39](../apps/sync/src/rooms.ts)) because it's a relay, not a participant.

## 4. Cursors: relative positions, not indexes

If Ana's cursor were sent as "index 120", it would be wrong as soon as Omar typed above it. Instead, [packages/editor/src/cursors.ts](../packages/editor/src/cursors.ts) sends **Yjs relative positions** (`toWireCursor`, line 20): "just before the character with id `(clientID, clock)`". Each receiver resolves that to an index in _its own_ replica (`resolveWireCursor`), so the cursor stays attached to the same character. The tests and the browser check show a selection on `greet(` moving from line 2 to line 3, still covering `greet(`, after a line is inserted above it.

The rest of the cursor flow in [binding.ts](../packages/editor/src/binding.ts):

- **Throttled to 50 ms** (line 66): a burst of cursor moves sends the first and the latest position, never a stale one.
- **Re-rendered on every text change** (line 127): relative positions don't move, but their absolute offsets do.
- **Remote awareness is untrusted:** names are escaped into CSS (`cssString`) and colours must be hex, so a malicious name can't inject styles.

**A bug worth telling in an interview:** on Windows, Monaco's text model uses `\r\n` line endings, so its character offsets ran one ahead of Yjs's (which stores `\n`) for every line. Edits would have landed in the wrong place, more so further down the file, and only for Windows users. We force the model to `\n` (`setEOL`, [binding.ts:51](../packages/editor/src/binding.ts)). It was caught by checking `editor.getValue() === ytext.toString()` in the browser.

## 5. Keeping connections honest

- **Heartbeat** ([heartbeat.ts](../apps/sync/src/heartbeat.ts)): ping every 25 s, `terminate()` after 2 missed pongs. A dead TCP connection (laptop lid closed, Wi-Fi gone) can otherwise look open for minutes, keeping a ghost cursor alive.
- **Reconnect:** y-websocket retries with exponential backoff (capped at 10 s, `TIMINGS.reconnectMaxMs`) and reruns the handshake, which sends only what's missing.
- **Input validation:** the room name must match `project:<id>` or `file:<id>`, messages must be binary and at most 2 MB, and malformed or unknown messages close the socket with code `4400`.
- **Graceful shutdown:** sockets are closed with `4000`, meaning "reconnect" (Phase 4 points clients at another instance).

## Questions you'll likely get

- **"What happens if two people type at the same position at the same time?"** Both inserts survive. Yjs orders them deterministically, so everyone sees the same order. Proven by the property test, and seen as `QZQZ…` in the browser.
- **"How do you know it converges?"** [convergence.test.ts](../apps/sync/test/convergence.test.ts) runs fast-check over 1,000 random scenarios: 3 replicas, random inserts and deletes, updates delivered in random order with random duplicates. It asserts identical text and identical state vectors. A second property, "no deletes means no lost characters", checks we're not converging by losing data. A third test runs the same idea through the real server with 3 real clients. A deliberately broken network makes the property fail, with a shrunk minimal counterexample.
- **"Why not Operational Transformation?"** OT needs a central server to transform every pair of concurrent operations, and that's notoriously hard to get right. With a CRDT the server only relays and stores.
- **"What's the cost?"** Each character carries metadata, and deleted characters leave small tombstones. The server holds a replica of each open document. Mitigations: lazy loading per file, unloading idle rooms, snapshot compaction (Phase 2).
- **"What isn't done yet?"** No auth (Phase 2). No persistence, so the server's copy lives only as long as the room is loaded and clients push it back on reconnect (Phase 2). One instance only (Redis in Phase 4). Updates aren't batched per 16 ms frame yet (Phase 4).
- **"Any gotchas?"** Initial content must be created by exactly one party. The demo seeds text only if the doc is still empty _after_ syncing, but two brand-new clients syncing at the same instant could both seed it. Real projects avoid this because files are created explicitly through the file tree (Phase 3).

## Phase 2 additions: who may join, who may write, and what is stored

### Joining a room ([connection.ts](../apps/sync/src/connection.ts), [auth.ts](../apps/sync/src/auth.ts))

The browser first asks the web app for a 5-minute token (`GET /api/projects/:id/ws-token`), then connects to `ws://sync/file:abc?token=…`. The server:

1. **Queues** every message that arrives while it checks the token and loads the document. The client sends its step 1 and awareness the moment the socket opens, and they must not be lost.
2. **Verifies the token:** signature, expiry, issuer and audience, with the algorithm pinned to HS256 (a token with `alg: none` is rejected). Failure closes with `4001`.
3. **Checks the document** exists in the `Document` table and belongs to the token's project. Failure closes with `4003`.
4. **Reads the role from Postgres**, not from the token, so a demotion applies on the next connect.
5. **Loads the document** (snapshot plus later log rows). Several sockets joining a cold room share one load.
6. Joins the room and **replays the queue** in order.

### Viewers ([rooms.ts](../apps/sync/src/rooms.ts) `handleSync`, [viewer-guard.ts](../apps/sync/src/viewer-guard.ts))

A viewer's step 1 is answered normally, so they receive the document. Their step 2 and updates are **never applied**. The interview-worthy detail is that you can't simply count every viewer step 2 as an attack. Yjs always includes the sender's _entire delete set_ in an update, so an honest viewer's handshake reply is non-empty even though it contains nothing new. `wouldChange()` answers "would this change our copy?":

- Any struct reaching past our state vector is new content, so yes. It reads the structs directly. `Y.encodeStateVectorFromUpdate` would be wrong here: it only counts a client whose structs start at clock 0. A viewer's second and third edits build on their first, which we refused, so they start later and would look empty. A browser test caught exactly this.
- No new structs and no deletions: no.
- Only deletions: apply the update to a throwaway copy and compare snapshots (state vector plus delete set).

Only real changes count. Three of them close the socket with `4003`. The real document is never touched.

### Awareness is server-stamped ([awareness-guard.ts](../apps/sync/src/awareness-guard.ts))

Before applying a client's awareness update, the server parses it (`count`, then `clientID, clock, JSON` per entry) and:

- overwrites `user` with the identity from the verified token, so nobody can show up as a teammate;
- drops entries for client ids owned by another user's connection, so nobody can delete or move someone else's cursor.

### Persistence ([persistence.ts](../apps/sync/src/persistence.ts))

- **Write:** `doc.on("update")` sends each update to the room's `DocPersistence` buffer. Every 500 ms, or at 100 updates, the buffer is merged (`Y.mergeUpdates`) into **one** `DocUpdate` row. Flushes run through a promise chain, so rows stay in order. A failed write keeps the buffer for the next try.
- **Load:** the latest `DocSnapshot`, then every `DocUpdate` after its `lastUpdateId`, applied with origin `LOAD_ORIGIN`, so loading doesn't re-persist or re-broadcast anything.
- **Compact:** after 500 rows or 10 minutes, write a snapshot of the in-memory doc and delete the rows it covers, in one transaction.
- **Why a crash loses nothing overall:** the server can lose at most the 500 ms buffer, but every client still has those edits. On reconnect the handshake's step 2 sends them again.
- **Unload / shutdown:** flush, snapshot, then destroy. A join that arrives mid-unload waits for it to finish, then loads fresh from Postgres.

### Questions you'll likely get (Phase 2)

- **"Why not put the role in the JWT?"** Tokens can't be revoked before they expire. Reading the role at join time means removing someone works on their next connection. Their open socket keeps working until it drops, a known gap; Phase 4 can push revocations through Redis.
- **"How do you stop a malicious client?"** The server never trusts the client: room ownership is checked against the token's project, roles come from the database, viewer updates are tested and dropped, awareness identity is server-stamped, and messages are size-limited and validated.
- **"What does Postgres actually store?"** Opaque Yjs binary: an append-only log of merged updates plus periodic full-state snapshots. It's the same idea as a database write-ahead log plus checkpoints.

## Phase 3 additions: a project of files

Decisions and trade-offs: [ADR 0004](adr/0004-workspace-presence-and-undo.md).

### Two kinds of rooms

- `project:{id}`: the file tree (`Y.Map "files"`, file id → `{path, isDir, createdBy, createdAt}`) and **all presence** for the project.
- `file:{id}`: one file's text. A client joins it only while the file is open in a tab ([apps/web/lib/collab/project-connection.ts](../apps/web/lib/collab/project-connection.ts) reference-counts them). Its awareness state is null; cursors for a file are read from the project room's presence, filtered by `activeFileId`.

### Tree edits are validated on the server ([project-guard.ts](../apps/sync/src/project-guard.ts))

Project-room updates from editors go through `projectUpdateError` before `Y.applyUpdate`: the update is applied to a probe copy, and each changed key must be a valid id whose value is a valid entry (the path rules are in [packages/protocol/src/files.ts](../packages/protocol/src/files.ts)), with at most 2,000 files. A bad update closes the socket with `4400` and never reaches the document. File content documents are created over REST (`POST /api/projects/:id/files`) first, so a tree entry always points at a real `Document` row in that project.

### Message type 4: room broadcast

"Bring everyone here" isn't state, so it doesn't belong in the document or in awareness. A client sends `[4][json {kind:"summon"}]`. The server ([rooms.ts](../apps/sync/src/rooms.ts) `handleBroadcast`):

- parses it strictly (unknown kinds close with `4400`);
- drops it silently if the same connection sent one less than 2 s ago;
- relays `{kind, from, at}` to the other peers, with `from` taken from the verified token.

The stock y-websocket client ignores unknown message types, and ours registers a handler for type 4.

### Per-user undo ([packages/editor/src/session.ts](../packages/editor/src/session.ts))

`new Y.UndoManager(text, { trackedOrigins: new Set([binding]) })`: only transactions whose origin is _this tab's_ Monaco binding are recorded. Remote updates arrive with the provider as origin, so they're never in the stack. Yjs undo works on item ids rather than positions, so undoing your edit after a teammate typed around it removes exactly your characters.

### Questions you'll likely get (Phase 3)

- **"Why a flat map for the tree instead of nested Y.Maps?"** A move is one `set` of a new path, so concurrent moves, renames and edits never conflict structurally (no cycles, no orphaned subtrees). The cost is that two people creating the same path both win; the UI marks the duplicate.
- **"How does follow mode know where to scroll?"** Each client publishes its visible line range in awareness (throttled to 50 ms). The follower opens the same file and centres that range.
- **"Can undo remove a teammate's text?"** No. The UndoManager only tracks our binding's origin, and the Playwright test checks it with real keystrokes.

## Phase 5 additions: refresh nudges, restore and comment anchors

### Broadcast kind "refresh" ([packages/protocol/src/messages.ts](../packages/protocol/src/messages.ts))

Comments and chat live in Postgres behind REST routes, not in Yjs. To make them feel live, a client that changed something sends a room broadcast (message type 4) with no content:

- `{kind: "refresh", topic: "comments", fileId}` (the file id must be a valid id), or
- `{kind: "refresh", topic: "chat"}`.

The server parses it strictly, stamps `from` and `at` as for summon, and relays it to local peers and, through the `aw:` Redis channel, to other instances. Limits are per kind: summon once per 2 s, refresh up to 5 per second per connection (a token bucket; extra nudges are dropped silently, not punished). Receivers re-fetch the comments of that file, or the chat messages after the last one they have. Clients also re-fetch on reconnect, so a lost nudge only delays an update.

### Restore is an ordinary edit ([packages/editor/src/restore.ts](../packages/editor/src/restore.ts))

Restoring an old version doesn't replace the document. The client diffs the live text against the old text (`fast-diff`) and applies the deletes and inserts in one transaction whose origin is the tab's Monaco binding. For the sync protocol it is just another update. For the per-user undo manager it is the user's own edit, so one Ctrl+Z reverts it, for everyone.

### Comment anchors ([packages/editor/src/anchors.ts](../packages/editor/src/anchors.ts))

A comment stores `Y.encodeRelativePosition` of its line's first character, the same mechanism live cursors use. The server stores the bytes and never interprets them; each client resolves them against its replica to get the current line.

### Questions you'll likely get (Phase 5)

- **"Why not keep comments in the Yjs document?"** They are durable, need per-user permissions (edit your own, owners delete any), and would make the document grow without bound. Postgres plus a content-free nudge keeps the document small and the rules on the server.
- **"Can a restore lose a teammate's concurrent typing?"** No. The restore is a set of deletes and inserts on specific items; text inserted concurrently by someone else is a different item and merges in.
- **"What happens to a comment if its line is deleted?"** The anchor resolves to the nearest surviving position, so the comment moves to the neighbouring line.
