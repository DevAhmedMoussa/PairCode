# ADR 0006: Version history, line comments, chat, import and export

Date: 2026-12-08 · Status: accepted

## Context

Phase 5 adds the collaboration features around the editor:

- version history with a diff view, restore, and named versions;
- line comments that stay on their line while people edit;
- a project chat;
- importing a public GitHub repository, and exporting a project as a zip.

Acceptance: a comment stays on the right line after 50 lines are inserted above it; restoring a version is visible to everyone and can be undone.

## Decisions

**A version is a `DocSnapshot` row.** The sync server already writes snapshots when it compacts a document (at most every 10 minutes of activity, or every 500 log rows) and when a room unloads. Those are the automatic versions. A named version (`POST …/versions {label}`, editors only) is a snapshot that the web app builds from Postgres (the latest snapshot plus later log rows), with a `label` and `createdById`.

- Both the web app and the sync server now load the snapshot with the **highest `lastUpdateId`**, not the newest row. Otherwise a named version written from slightly older data, after a compaction, would hide log rows that the compaction had already deleted. A regression test covers this.
- A named version may miss the last ≤ 500 ms of typing that the sync server hasn't flushed yet. The UI says "saved versions".

**Restore happens in the client, as an ordinary edit** ([restore.ts](../../packages/editor/src/restore.ts)).

- The client computes a character diff (`fast-diff`) between the live text and the old version, then applies only the deletes and inserts, in one Yjs transaction.
- The transaction's origin is the tab's Monaco binding, which is what the per-user `UndoManager` tracks. So:
  - the restore syncs to everyone like any edit;
  - one Ctrl+Z reverts it (we call `stopCapturing()` around it, so it is never merged with typing just before or after);
  - text a teammate types during the restore merges as a concurrent edit;
  - unchanged text keeps its Yjs identity, so cursors and comment anchors there survive.
- Rejected alternative: replacing the server's document with the old state. Yjs can't "go back": the old state is a subset of the new one, so the server would have to delete everything and re-insert it. That breaks every anchor and every undo stack, and the result can't be undone.

**Comment anchors are Yjs relative positions** ([anchors.ts](../../packages/editor/src/anchors.ts)). A comment stores `encodeRelativePosition` of the first character of its line. That character keeps its id however the text moves, so the comment follows its line. If the character is deleted, the anchor resolves to the neighbouring position and the comment moves to the nearby line instead of vanishing. Line numbers are computed in the client; the server never needs to understand the text.

- `Comment` gains `projectId` (cascade on delete, and a single-lookup permission check) and `editedAt`.
- Any member may comment, viewers included (spec: a reviewer "can follow and comment"). Authors edit their own comments. Resolving is open to the author and to editors. Deleting is open to the author and the owner. Threads are one level deep; replies share the thread's anchor.

**Chat is a Postgres table, not a Yjs array.** Messages are durable (CLAUDE.md: anything durable goes to Postgres), and a Yjs array in the project document would grow forever toward the 2 MB document limit. Rate limit: 10 messages per 10 s per person per project.

**Live updates use a "refresh" room broadcast.** After a comment or chat change, the client sends `{kind: "refresh", topic: "comments", fileId}` or `{kind: "refresh", topic: "chat"}` on the existing room-broadcast message type. The server validates it, stamps the sender as it does for "bring everyone here", and relays it (across instances too). Receivers re-fetch from the REST API.

- The broadcast carries no content, so a forged or replayed nudge costs one GET at most.
- Rate limits are per kind: summon at most once per 2 s, refresh up to 5 per second per connection (token bucket).
- Clients also re-fetch on every reconnect, so a lost nudge only delays an update.

**Import only creates new projects** ([transfer.ts](../../apps/web/lib/server/transfer.ts)).

- Only `https://github.com/{owner}/{repo}[.git][/tree/{ref}]` is accepted. The download URL (`codeload.github.com/…/zip/{ref}`) is built from the parsed parts, so the server can't be pointed at another host (SSRF).
- Limits: 30 MB download (checked while streaming), 20 s timeout.
- Skipped: `.git`, `node_modules` and other dependency or build folders; binaries (a NUL byte in the first 8 KB); files that aren't UTF-8; files over 1 MB; paths that fail `pathError`. Folders count toward the 2,000-entry limit, as they do in the sync server's tree guard.
- Line endings become LF (Monaco models are LF-only).
- The project, its owner membership, the tree (with real folder entries), the documents and their initial updates are written in one transaction, so a failed import leaves nothing behind.
- Importing into an existing project was rejected: a sync server holding that document in memory could discard rows written behind its back at its next compaction.

**Export builds a zip from Postgres** (`fflate`). Every file's saved text goes at its path, plus empty folders. Only documents that really belong to the project are exported: the tree is written by clients, and an editor could otherwise put another project's file id into it. Two entries with the same path (a race the tree allows, see ADR 0004) become "name (2).ext". Like named versions, an export may miss the last ≤ 500 ms of typing.

## Consequences

- No sync-protocol change except the new broadcast kinds. Old clients ignore broadcasts they don't know; the server closes connections that send unknown kinds (as before).
- Comments and versions are per file. Restoring deleted files, or the tree itself, is out of scope.
- New dependencies: `fast-diff` (packages/editor) and `fflate` (apps/web). Both are pure JavaScript.
