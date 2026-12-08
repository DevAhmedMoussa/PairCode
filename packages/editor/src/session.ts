import type * as MonacoNs from "monaco-editor";
import type { editor as MonacoEditor, IRange } from "monaco-editor";
import { MonacoBinding } from "y-monaco";
import * as Y from "yjs";
import type { Awareness as AwarenessProtocol } from "y-protocols/awareness";
import { TIMINGS, baseName, type Awareness, type AwarenessUser } from "@paircode/protocol";
import { anchorLine, resolveAnchorLine } from "./anchors.js";
import { collectRemoteCursors, cursorCss, toWireCursor, type RemoteCursor } from "./cursors.js";
import { restoreText } from "./restore.js";
import { throttle } from "./throttle.js";

/** The parts of the Monaco API we use, passed in so this package never imports Monaco at runtime. */
export type MonacoApi = Pick<
  typeof MonacoNs,
  "editor" | "Uri" | "languages" | "KeyMod" | "KeyCode"
>;

export type OpenFile = { fileId: string; path: string; doc: Y.Doc; text: Y.Text };

export type EditorSessionOptions = {
  monaco: MonacoApi;
  editor: MonacoEditor.IStandaloneCodeEditor;
  /** The project room's awareness: presence for the whole project travels here. */
  awareness: AwarenessProtocol;
  user: AwarenessUser;
  readOnly: boolean;
  /** Called with the remote cursors in the active file (for presence UI). */
  onRemoteCursors?: (cursors: RemoteCursor[]) => void;
  /** Called after any change (local or remote) to the active file's text. */
  onActiveTextChange?: () => void;
  /** Called when the user clicks a comment marker in the glyph margin (1-based line). */
  onCommentMarkerClick?: (line: number) => void;
};

/** A comment thread to mark in the glyph margin, anchored to a line of the active file. */
export type CommentMarker = { id: string; anchor: Uint8Array; resolved: boolean };

/** monaco.editor.EndOfLineSequence.LF (a const enum value). */
const LF = 0;
/** How long "typing" shows after a keystroke, and how often we may re-announce it. */
const TYPING_MS = 2_000;
const TYPING_REFRESH_MS = 1_000;

const BASE_CSS = `
.pc-caret { position: relative; border-left: 2px solid; margin-left: -1px; }
.pc-caret::after {
  position: absolute; left: -2px; top: -1.35em; padding: 0 4px; border-radius: 3px 3px 3px 0;
  color: #fff; font: 600 11px/1.35em system-ui, sans-serif; white-space: nowrap;
  pointer-events: none; z-index: 10;
}
.pc-caret-followed::after { animation: pc-pulse 1.2s ease-in-out infinite; }
@keyframes pc-pulse { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.12); opacity: .75; } }
.pc-comment-glyph { cursor: pointer; }
.pc-comment-glyph::before {
  content: ""; display: block; width: 10px; height: 10px; margin: 4px 0 0 4px;
  border-radius: 50% 50% 50% 0; background: #f59e0b;
}
.pc-comment-glyph-resolved::before { background: #9ca3af; }
`;

type FileState = {
  file: OpenFile;
  model: MonacoEditor.ITextModel;
  binding: MonacoBinding;
  undo: Y.UndoManager;
  viewState: MonacoEditor.ICodeEditorViewState | null;
  observer: (event: Y.YTextEvent) => void;
};

/**
 * One Monaco editor showing one of several open files.
 *
 * - Text: each open file gets a Monaco model bound to its Y.Text by y-monaco. Switching
 *   tabs swaps the model (keeping each tab's scroll and selection).
 * - Undo: one Y.UndoManager per file that tracks only *our* binding as origin, so Ctrl+Z
 *   reverts our own edits and never a teammate's (spec "Per-user undo"). Monaco's built-in
 *   undo would be wrong here: remote edits shift the offsets it remembers.
 * - Presence: activeFileId, cursor (Yjs relative positions), viewport and typingUntil go
 *   into the project awareness; remote cursors in the active file come back as decorations.
 */
export class EditorSession {
  private readonly files = new Map<string, FileState>();
  private active: FileState | null = null;
  private followedClient: number | null = null;
  private readonly interactionListeners = new Set<() => void>();
  private readonly cleanups: Array<() => void> = [];
  private readonly style: HTMLStyleElement;
  private readonly decorations: MonacoEditor.IEditorDecorationsCollection;
  private readonly commentDecorations: MonacoEditor.IEditorDecorationsCollection;
  private commentMarkers: CommentMarker[] = [];
  private typingUntil = 0;

  constructor(private readonly opts: EditorSessionOptions) {
    const { editor, awareness, user, monaco } = opts;
    const initial: Awareness = {
      user,
      activeFileId: null,
      cursor: null,
      viewport: null,
      following: null,
      typingUntil: null,
    };
    awareness.setLocalState(initial);

    this.style = document.createElement("style");
    this.style.dataset.paircode = "cursors";
    this.style.textContent = BASE_CSS;
    document.head.appendChild(this.style);
    this.decorations = editor.createDecorationsCollection();
    this.commentDecorations = editor.createDecorationsCollection();

    const publishCursor = throttle(() => {
      const active = this.active;
      const selection = editor.getSelection();
      if (!active || !selection || editor.getModel() !== active.model) return;
      const anchor = active.model.getOffsetAt(selection.getSelectionStart());
      const head = active.model.getOffsetAt(selection.getPosition());
      awareness.setLocalStateField("cursor", toWireCursor(active.file.text, anchor, head));
    }, TIMINGS.awarenessThrottleMs);
    const publishViewport = throttle(() => {
      const ranges = editor.getVisibleRanges();
      const first = ranges[0];
      const last = ranges.at(-1);
      if (!this.active || !first || !last) return;
      awareness.setLocalStateField("viewport", {
        firstLine: first.startLineNumber,
        lastLine: last.endLineNumber,
      });
    }, TIMINGS.awarenessThrottleMs);
    this.publishCursor = publishCursor;
    this.publishViewport = publishViewport;

    const subs = [
      editor.onDidChangeCursorSelection(() => publishCursor()),
      editor.onDidScrollChange(() => publishViewport()),
      editor.onDidLayoutChange(() => publishViewport()),
      editor.onDidBlurEditorText(() => publishCursor.flush()),
    ];
    this.cleanups.push(() => {
      publishCursor.cancel();
      publishViewport.cancel();
      subs.forEach((s) => s.dispose());
    });

    // Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y go to our per-user undo manager.
    const { KeyMod, KeyCode } = monaco;
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyZ, () => this.undo());
    editor.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ, () => this.redo());
    editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyY, () => this.redo());

    // Anything the user does in the editor (spec: "any local keypress, click or scroll")
    // is reported, so follow mode can stop. Programmatic scrolling fires none of these.
    // getContainerDomNode, not getDomNode: the latter is null while no file is shown.
    const dom = editor.getContainerDomNode();
    const notify = () => this.interactionListeners.forEach((l) => l());
    for (const type of ["keydown", "mousedown", "wheel"] as const) {
      dom.addEventListener(type, notify, { capture: true, passive: true });
      this.cleanups.push(() => dom.removeEventListener(type, notify, { capture: true }));
    }

    // Clicking a comment marker in the glyph margin opens that thread.
    const glyphClicks = editor.onMouseDown((event) => {
      const line = event.target.position?.lineNumber;
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !line) return;
      if (this.commentLines().has(line)) opts.onCommentMarkerClick?.(line);
    });
    this.cleanups.push(() => glyphClicks.dispose());

    const render = () => this.renderCursors();
    awareness.on("change", render);
    this.cleanups.push(() => awareness.off("change", render));
  }

  private readonly publishCursor: ReturnType<typeof throttle>;
  private readonly publishViewport: ReturnType<typeof throttle>;

  get activeFileId(): string | null {
    return this.active?.file.fileId ?? null;
  }

  /** Called on any local keypress, click or wheel in the editor. Returns an unsubscribe. */
  onUserInteraction(listener: () => void): () => void {
    this.interactionListeners.add(listener);
    return () => this.interactionListeners.delete(listener);
  }

  isOpen(fileId: string): boolean {
    return this.files.has(fileId);
  }

  /** Creates the model and binding for a file (idempotent). */
  attach(file: OpenFile): void {
    const existing = this.files.get(file.fileId);
    if (existing) {
      this.rename(file.fileId, file.path);
      return;
    }
    const { monaco, editor } = this.opts;
    const uri = monaco.Uri.parse(
      `inmemory://paircode/${file.fileId}/${encodeURIComponent(baseName(file.path))}`,
    );
    const model = monaco.editor.createModel("", this.languageFor(file.path), uri);
    // Yjs indexes and Monaco offsets must count characters the same way: force "\n" line
    // endings (on Windows Monaco would otherwise use "\r\n", 2 characters per line break).
    model.setEOL(LF);
    const binding = new MonacoBinding(file.text, model, new Set([editor]));
    const undo = new Y.UndoManager(file.text, {
      trackedOrigins: new Set([binding]),
      captureTimeout: 500,
    });
    const state: FileState = { file, model, binding, undo, viewState: null, observer: () => {} };

    state.observer = (event) => {
      if (this.active !== state) return;
      const origin = event.transaction.origin;
      if (origin === binding) this.markTyping();
      // After an undo/redo, put the caret where the change happened (y-monaco would
      // otherwise keep it wherever it was, which may be far away).
      if (origin === undo) {
        let index = 0;
        let at: number | null = null;
        for (const op of event.delta) {
          if (op.retain !== undefined) index += op.retain;
          else if (typeof op.insert === "string") {
            index += op.insert.length;
            at = index;
          } else if (op.delete !== undefined) at = index;
        }
        if (at !== null) {
          const pos = model.getPositionAt(at);
          editor.setPosition(pos);
          editor.revealPositionInCenterIfOutsideViewport(pos);
        }
      }
      // Remote cursors and comment anchors are relative positions: their lines move with
      // every edit.
      this.renderCursors();
      this.renderComments();
      this.opts.onActiveTextChange?.();
    };
    // Registered after y-monaco's observer, so the model is already updated when this runs.
    file.text.observe(state.observer);
    this.files.set(file.fileId, state);
  }

  /** Shows a file (or nothing) in the editor and announces it in awareness. */
  show(fileId: string | null): void {
    const { editor, awareness } = this.opts;
    const next = fileId ? (this.files.get(fileId) ?? null) : null;
    if (next === this.active) return;
    if (this.active) this.active.viewState = editor.saveViewState();
    this.active = next;
    editor.setModel(next?.model ?? null);
    if (next?.viewState) editor.restoreViewState(next.viewState);
    editor.updateOptions({ readOnly: this.opts.readOnly || !next });
    awareness.setLocalStateField("activeFileId", next?.file.fileId ?? null);
    awareness.setLocalStateField("cursor", null);
    this.publishCursor();
    this.publishViewport();
    this.renderCursors();
    this.commentMarkers = [];
    this.renderComments();
  }

  /** Disposes a file's model and binding (its tab was closed or the file deleted). */
  detach(fileId: string): void {
    const state = this.files.get(fileId);
    if (!state) return;
    if (this.active === state) this.show(null);
    state.file.text.unobserve(state.observer);
    state.undo.destroy();
    state.binding.destroy();
    state.model.dispose();
    this.files.delete(fileId);
  }

  rename(fileId: string, path: string): void {
    const state = this.files.get(fileId);
    if (!state || state.file.path === path) return;
    state.file = { ...state.file, path };
    this.opts.monaco.editor.setModelLanguage(state.model, this.languageFor(path));
  }

  undo(): void {
    if (!this.opts.readOnly) this.active?.undo.undo();
  }

  redo(): void {
    if (!this.opts.readOnly) this.active?.undo.redo();
  }

  /** The active file's current text, or null when no file is shown. */
  activeText(): string | null {
    return this.active?.file.text.toString() ?? null;
  }

  /**
   * Restores the active file to `target` (an older version) by applying only the
   * difference, as our own edit: it syncs to everyone and one Ctrl+Z undoes it.
   */
  restoreActive(target: string): { deleted: number; inserted: number } | null {
    const active = this.active;
    if (!active || this.opts.readOnly) return null;
    // Its own undo step: don't merge with typing just before or after (captureTimeout).
    active.undo.stopCapturing();
    const result = restoreText(active.file.text, target, active.binding);
    active.undo.stopCapturing();
    return result;
  }

  /** The line the caret is on in the active file (1-based), or null. */
  caretLine(): number | null {
    if (!this.active) return null;
    return this.opts.editor.getPosition()?.lineNumber ?? null;
  }

  /** An anchor for `line` of the active file, to store with a new comment. */
  anchorForLine(line: number): Uint8Array | null {
    return this.active ? anchorLine(this.active.file.text, line) : null;
  }

  /** Current line of a stored comment anchor in the active file (null if it isn't there). */
  lineOfAnchor(anchor: Uint8Array): number | null {
    return this.active ? resolveAnchorLine(this.active.file.text, anchor) : null;
  }

  /** Marks these comment threads in the glyph margin of the active file. */
  setCommentMarkers(markers: CommentMarker[]): void {
    this.commentMarkers = markers;
    this.renderComments();
  }

  /** Scrolls a line into view and puts the caret on it. */
  revealLine(line: number): void {
    const { editor, monaco } = this.opts;
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.revealLineInCenterIfOutsideViewport(line, monaco.editor.ScrollType.Smooth);
  }

  /** Follow mode: scroll so the followed person's viewport is centred (smoothly). */
  revealViewport(viewport: { firstLine: number; lastLine: number }): void {
    const center = Math.round((viewport.firstLine + viewport.lastLine) / 2);
    this.opts.editor.revealLineInCenter(center, this.opts.monaco.editor.ScrollType.Smooth);
  }

  /** Highlights (pulses) one remote client's cursor label, e.g. the person we follow. */
  setFollowedClient(clientId: number | null): void {
    if (this.followedClient === clientId) return;
    this.followedClient = clientId;
    this.renderCursors();
  }

  focus(): void {
    this.opts.editor.focus();
  }

  destroy(): void {
    for (const fileId of [...this.files.keys()]) this.detach(fileId);
    this.cleanups.forEach((c) => c());
    this.decorations.clear();
    this.commentDecorations.clear();
    this.style.remove();
    this.opts.awareness.setLocalState(null);
  }

  private markTyping(): void {
    const now = Date.now();
    if (this.typingUntil - now > TYPING_MS - TYPING_REFRESH_MS) return; // announced recently
    this.typingUntil = now + TYPING_MS;
    this.opts.awareness.setLocalStateField("typingUntil", this.typingUntil);
  }

  private languageFor(path: string): string {
    const name = baseName(path).toLowerCase();
    const dot = name.lastIndexOf(".");
    const ext = dot >= 0 ? name.slice(dot) : "";
    for (const lang of this.opts.monaco.languages.getLanguages()) {
      if (lang.extensions?.includes(ext) || lang.filenames?.includes(name)) return lang.id;
    }
    return "plaintext";
  }

  /** Lines (1-based) that carry an open comment marker, with their resolved state. */
  private commentLines(): Map<number, boolean> {
    const lines = new Map<number, boolean>();
    for (const marker of this.commentMarkers) {
      const line = this.lineOfAnchor(marker.anchor);
      if (line === null) continue;
      // One open thread on a line wins over resolved ones.
      lines.set(line, (lines.get(line) ?? true) && marker.resolved);
    }
    return lines;
  }

  private renderComments(): void {
    if (!this.active) {
      this.commentDecorations.clear();
      return;
    }
    this.commentDecorations.set(
      [...this.commentLines()].map(([line, resolved]) => ({
        range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
        options: {
          glyphMarginClassName: resolved
            ? "pc-comment-glyph pc-comment-glyph-resolved"
            : "pc-comment-glyph",
          glyphMarginHoverMessage: { value: resolved ? "Resolved comment" : "Comment" },
        },
      })),
    );
  }

  private renderCursors(): void {
    const active = this.active;
    const { awareness } = this.opts;
    if (!active) {
      this.decorations.clear();
      this.style.textContent = BASE_CSS;
      this.opts.onRemoteCursors?.([]);
      return;
    }
    const { model } = active;
    const cursors = collectRemoteCursors(
      awareness.getStates(),
      awareness.clientID,
      active.file.doc,
      active.file.text,
      active.file.fileId,
    );
    this.style.textContent = BASE_CSS + cursorCss(cursors);
    this.decorations.set(
      cursors.flatMap((c) => {
        const head = model.getPositionAt(c.head);
        const caret: IRange = {
          startLineNumber: head.lineNumber,
          startColumn: head.column,
          endLineNumber: head.lineNumber,
          endColumn: head.column,
        };
        const followed = c.clientId === this.followedClient ? " pc-caret-followed" : "";
        const result: MonacoEditor.IModelDeltaDecoration[] = [
          {
            range: caret,
            options: {
              beforeContentClassName: `pc-caret pc-caret-${c.clientId}${followed}`,
              stickiness: 1, // NeverGrowsWhenTypingAtEdges
            },
          },
        ];
        if (c.anchor !== c.head) {
          const start = model.getPositionAt(Math.min(c.anchor, c.head));
          const end = model.getPositionAt(Math.max(c.anchor, c.head));
          result.push({
            range: {
              startLineNumber: start.lineNumber,
              startColumn: start.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            },
            options: { className: `pc-selection-${c.clientId}` },
          });
        }
        return result;
      }),
    );
    this.opts.onRemoteCursors?.(cursors);
  }
}
