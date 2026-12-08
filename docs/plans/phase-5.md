# Phase 5 plan: collaboration features

Spec items:

- version history with diff and restore, and named snapshots;
- line comments anchored with relative positions, and room chat;
- import a public GitHub repo, and export a project as a zip.

**Acceptance:** a comment stays on the right line after 50 lines are inserted above it; restoring a version is visible to everyone and can be undone.

## 1. Version history

- **What a "version" is.** A row in `DocSnapshot`. Two kinds already exist:
  - automatic snapshots, written by the sync server on compaction (at most every 10 minutes of activity, or every 500 log rows) and when a room unloads;
  - named snapshots, which add a `label` and are kept forever.
- **Named snapshot.** `POST /api/projects/:id/files/:fileId/versions {label}`, editors only.
  - The web app rebuilds the current state from Postgres (snapshot plus later rows) and writes a labelled snapshot with `lastUpdateId` = the last row it read.
  - This is safe alongside the sync server: compaction only deletes rows ≤ the server's own `upToId`, and every snapshot's contents cover everything up to its `lastUpdateId`.
  - It may miss the last ≤ 500 ms of unflushed typing; the UI says "saved versions".
- **List and read.** `GET …/versions` (id, label, createdAt, author for named ones) and `GET …/versions/:versionId` (that version's text). Viewers can read history.
- **Diff.** Monaco's diff editor, read-only: the old version on the left, the live text on the right.
- **Restore, done in the client.** The client computes a character diff between the live `Y.Text` and the old text (`fast-diff`) and applies it as Yjs deletes and inserts in one transaction.
  - The transaction uses the local binding's origin, so it is an ordinary edit: it syncs to everyone, and the restorer's per-user undo (Ctrl+Z) reverts it.
  - Text a teammate types during the restore merges like any concurrent edit.
  - Viewers don't get the button, and the server would reject their edit anyway.
- **Out of scope:** restoring deleted files or the tree itself. A file version restores that file's text only.

## 2. Line comments

- **Anchor.** `Y.encodeRelativePosition` for the start of the commented line, stored in `Comment.anchor`. A relative position points at a character's permanent id, so inserting 50 lines above moves the comment with its line. If the anchored character is deleted, Yjs resolves the anchor to the nearest surviving position, so the comment lands on the neighbouring line instead of vanishing.
- **Schema (migration).**
  - Add `projectId` (foreign key, cascade) to `Comment`, so permission checks are one lookup and deleting a project removes its comments.
  - Keep the spec's `fileId`, `parentId` (replies), `resolved`, `body` (≤ 4,000 characters).
- **API.** `GET/POST /api/projects/:id/files/:fileId/comments` and `PATCH/DELETE /api/projects/:id/comments/:commentId` (edit body, resolve or reopen).
  - Viewers may comment (spec user story: "they can follow and comment").
  - Authors edit and delete their own comments; owners may delete any.
  - Resolving is open to the author and to editors.
- **Live updates.** After a change, the client sends a room broadcast `{kind: "refresh", topic: "comments", fileId}`. The server stamps it as before, and the other clients re-fetch.
  - The broadcast rate limit becomes per kind: summon once per 2 s, refresh up to 5 per second.
  - Clients also re-fetch on reconnect, so a lost nudge only delays an update.
- **UI.**
  - A comment icon in the glyph margin of anchored lines.
  - A "Comments" side panel for the active file (threads, replies, resolve, show resolved).
  - "Add comment" on the current line (button and Ctrl+Alt+M).

## 3. Room chat

- **Storage.** New `ChatMessage` table (`id`, `projectId`, `authorId`, `body` ≤ 2,000 characters, `createdAt`). It is durable, so it goes to Postgres, per the rule in CLAUDE.md. It is not a Yjs array: that would make the project document grow forever and hit its 2 MB limit.
- **API.** `GET /api/projects/:id/chat?after=<id>` (the last 100 messages, then newer) and `POST` (members, viewers included; at most 10 messages per 10 s per user).
- **Live updates.** The same `refresh` broadcast (`topic: "chat"`), plus a re-fetch on reconnect.
- **UI.** A chat panel with an unread badge.

## 4. Import and export

- **Import.** "New project from GitHub":
  - accepts only `https://github.com/{owner}/{repo}[/tree/{ref}]` (strictly parsed, so it can't be pointed at other hosts);
  - the server downloads `codeload.github.com/{owner}/{repo}/zip/{ref}` with a 30 MB cap and a timeout, and unzips with `fflate`.
  - Skipped: `.git/`, `node_modules/`, binary files (a NUL byte in the first 8 KB) and files over 2 MB. Paths must pass `pathError`, and at most 2,000 files are imported. The result lists what was skipped.
  - It creates the project, the tree entries and each file's `Document` plus its initial update in one transaction, like `createProject` does today.
  - **Only into a new project.** Writing into a project whose documents a sync server holds in memory could be lost at its next compaction.
- **Export.** `GET /api/projects/:id/export` streams `{project-name}.zip` built from Postgres (tree plus every file's text). Any member can export. Like named snapshots, it may miss the last ≤ 500 ms of typing.

## 5. Tests

- **packages/editor (unit):**
  - a comment anchor resolves to the same line after 50 lines are inserted above (acceptance), and after edits on the line itself;
  - restore produces the old text, undo returns the previous text, and a concurrent remote edit during restore survives.
- **apps/web (Postgres integration):**
  - versions: create, list, read; permissions;
  - comments: create, reply, edit, resolve, delete; viewer/editor/owner rules; non-members get 404;
  - chat: post, fetch, rate limit;
  - import: from a zip fixture built in the test, with `fetch` mocked, covering the skip rules and the limits;
  - export: zip contents.
- **apps/sync:** broadcast `refresh` parsing and per-kind rate limits.
- **Playwright:**
  - Ana comments on a line and Omar inserts 50 lines above; the comment stays on its line for both;
  - Ana restores an old version; Omar sees it, and Ana's Ctrl+Z brings the text back.

## 6. Docs

- ADR 0006 (history, comments, chat, import and export decisions);
- `sync-protocol.md` (the `refresh` broadcast);
- README and RECAP.

## New dependencies

- `fast-diff` (restore; the same diff library the Yjs ecosystem uses);
- `fflate` (zip in and out; no native code).
