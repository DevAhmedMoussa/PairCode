# ADR 0002: Sync protocol, server replica, and editor binding

Date: 2026-12-03 · Status: accepted

## Context

Phase 1 needs two browsers editing one document through our own sync server, with live cursors. The spec names Yjs, `y-protocols`, `y-websocket` and `y-monaco`.

## Decisions

1. **Standard y-websocket wire protocol, our own server.** Messages are `[varint type][payload]` with sync (step 1, step 2, update), awareness and query-awareness. The stock `y-websocket` client provider works unchanged; the server (rooms, auth, limits, persistence, fan-out) is ours. `y-websocket` 3.x is client-only now, which fits.
2. **The server keeps a `Y.Doc` replica per room.** It answers late joiners' handshakes, is what gets persisted (Phase 2), and lets instances catch up through state vectors (Phase 4). Rooms are unloaded after 60 s empty.
3. **Doc updates go to everyone except the author; awareness goes to everyone including the sender.** The echo keeps a lone client's connection alive: y-websocket reconnects after 30 s of silence, and browsers can't see ping frames.
4. **y-monaco for text only; our own cursor layer.** y-monaco would store the cursor as `selection` and draw unlabelled carets. Ours uses the spec's `cursor` field (Yjs relative positions), a 50 ms coalescing throttle, name labels, and escapes untrusted names and colours.
5. **Monaco model forced to LF.** Otherwise Windows clients (CRLF) disagree with Yjs on offsets.
6. **Monaco core only** (`monaco-editor/editor/editor.api.js` plus TypeScript highlighting). The full entry adds the LSP client and language-service workers we don't use.

## Workaround: y-monaco and Monaco ≥ 0.56

`y-monaco` (last released 2024) imports `monaco-editor/esm/vs/editor/editor.api.js`. Monaco 0.56+ changed its `exports` map, so that specifier now resolves to a path that doesn't exist. `apps/web/next.config.ts` aliases it to `monaco-editor/editor/editor.api.js`, the same file, so there is exactly one Monaco instance.

**Revisit if:** y-monaco ships a fix, or causes another problem. Then the fallback is our own text binding in `packages/editor` (about 100 lines: Monaco `onDidChangeModelContent` → `Y.Text` ops, `Y.Text.observe` → `applyEdits`, guarded by a mutex).

## Deferred

- **16 ms update batching** needs our own client provider. It lands with the Phase 4 latency work.

## Consequences

The sync code is small and fully ours to explain; see `docs/sync-protocol.md`. The alias is the one piece of build configuration that depends on a third-party package's internals.
