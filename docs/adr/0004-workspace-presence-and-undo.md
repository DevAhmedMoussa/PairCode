# ADR 0004: Workspace (file tree and tabs), presence, follow mode and per-user undo

Date: 2026-12-08 · Status: accepted

## Context

Phase 3 turns one shared file into a project. The spec asks for a project document holding the file tree, file documents loaded lazily, tabs, a presence bar showing who is in which file and who is typing, follow mode and "Bring everyone here", per-user undo, and Playwright tests for co-editing, follow mode and offline merge.

## Decisions

**Two kinds of rooms.** `project:{projectId}` holds the tree and the project's presence. `file:{fileId}` holds one file's text (`Y.Text "content"`). A client joins the project room once and a file room only while that file is open in a tab, so a 2,000-file project costs nothing until files are opened. Tabs share one Monaco editor; each file has its own model and saved view state.

**The tree is a flat map, not nested Yjs types.** The project doc has one `Y.Map "files"`: file id → `{path, isDir, createdBy, createdAt}`. Renaming or moving is a single `set` of a new path, so a rename and a concurrent edit to the same file never conflict. A file id never changes, so its content document follows it through renames. Concurrent operations converge like this:

- Two people create the same path: both entries survive and the UI marks them as duplicates. No data is dropped.
- A delete races a rename: last-writer-wins on that key.

Folders exist when files live in them; an empty folder is an explicit `isDir` entry. Folders have no content document. Folder moves rewrite their children's paths in one transaction (`planMove`).

**Files are registered over REST before they appear in the tree.** `POST /api/projects/:id/files` creates the `Document` row (`file:{id}`, server-chosen random id). Only then does the client add the tree entry. This keeps the Phase 2 rule that a token can't create unlimited rooms. It also means a file id in the tree always refers to a real document in this project. Viewers get 403; a project with 2,000 files gets 409.

**The sync server validates project-doc updates.** Clients edit the tree with ordinary Yjs updates, so any editor could write anything. `projectUpdateError` applies each update to a probe copy and checks every changed key:

- only the `files` root type;
- valid ids;
- exactly the four fields with valid types;
- paths that pass `pathError`: no `..`, no absolute paths, no reserved characters, at most 512 characters;
- at most 2,000 entries.

A refused update closes the socket with `4400` and is never applied. Duplicate paths are allowed (see above).

**Presence lives on the project room's awareness.** One awareness state per tab carries: identity (stamped by the server), active file id, cursor, viewport (first and last visible line), who they follow, and a `typingUntil` timestamp. File rooms set their awareness state to null. This is why the presence bar, the tree dots and the tab dots can show where everyone is without joining every file. The editor cursor layer reads presence for the active file.

**Typing indicator.** It's derived from local edits (binding-origin text changes): `typingUntil = now + 2 s`, refreshed at most once a second. Readers cap it at 5 s, so a stale or malicious timestamp can't show "typing" forever.

**Follow mode.** Following a user tracks their most recently updated client, using awareness `meta.lastUpdated`, so the leader's freshest tab wins. On each leader change the follower opens the leader's file and centres their viewport (`revealLineInCenter`). Any keydown, mousedown or wheel by the follower stops following and shows a toast with "Resume". Switching tabs by hand also stops it.

**"Bring everyone here" is a new message type (4, `broadcast`).** It is a stateless room message, not awareness, because it is a one-off event. The client sends `{kind: "summon"}`. The server:

- rejects anything else with `4400`;
- stamps the verified sender identity and time;
- relays it to the other peers;
- silently drops a second summon from the same connection within 2 s.

Recipients see an "Accept" banner for 20 s. Accepting starts following the sender.

**Per-user undo.** Each file model has a `Y.UndoManager` tracking only the local binding's transaction origin, with `captureTimeout: 500 ms`. Remote edits are applied with other origins, so undo never reverts a teammate's work, even when the two edits are interleaved. Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y are routed to the UndoManager instead of Monaco's own stack.

**Existing Phase 2 projects** get their tree seeded once, the first time the project page is opened (`ensureProjectTree`). The seed is a deterministic update with client id 1, so two concurrent first loads produce the same update and Yjs deduplicates it.

**End-to-end tests (Playwright, Chromium).** Two browser contexts sign in through the dev login and share a project created over the API. The suite covers:

- co-editing (each side sees the other within 500 ms), presence and the typing indicator;
- the shared tree;
- follow mode: switches file, scrolls with the leader, a keypress stops it, Bring everyone here;
- undo only reverting your own edits;
- 20 s of offline typing on both sides merging on reconnect.

Results and traces are written outside `apps/web`, because the Next dev server watches that folder and reloads the page on every write.

## Consequences

- The tree has no move/rename conflicts but can briefly show duplicate paths after a race. That is visible and fixable by a user, and better than silently losing a file.
- Deleting a file removes its tree entry only. The `Document` row and its history remain, ready for version history and restore.
- Presence costs one awareness state per tab in the project room, however many files are open.
- Follow mode depends on clocks only through awareness timestamps from the same server, so clock skew between browsers doesn't matter.
