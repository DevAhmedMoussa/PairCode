import type { editor as MonacoEditor, IRange } from "monaco-editor";
import { MonacoBinding } from "y-monaco";
import type * as Y from "yjs";
import type { Awareness as AwarenessProtocol } from "y-protocols/awareness";
import { TIMINGS, type Awareness, type AwarenessUser } from "@paircode/protocol";
import { collectRemoteCursors, cursorCss, toWireCursor, type RemoteCursor } from "./cursors.js";
import { throttle } from "./throttle.js";

export type BindEditorOptions = {
  editor: MonacoEditor.IStandaloneCodeEditor;
  doc: Y.Doc;
  text: Y.Text;
  awareness: AwarenessProtocol;
  user: AwarenessUser;
  fileId: string;
  /** Called whenever the set of remote cursors changes (for presence UI). */
  onRemoteCursors?: (cursors: RemoteCursor[]) => void;
};

/** monaco.editor.EndOfLineSequence.LF (a const enum value, so no runtime Monaco import). */
const LF = 0;

/** Base styles shared by every remote cursor; per-client colours come from cursorCss(). */
const BASE_CSS = `
.pc-caret { position: relative; border-left: 2px solid; margin-left: -1px; }
.pc-caret::after {
  position: absolute; left: -2px; top: -1.35em; padding: 0 4px; border-radius: 3px 3px 3px 0;
  color: #fff; font: 600 11px/1.35em system-ui, sans-serif; white-space: nowrap;
  pointer-events: none; z-index: 10;
}
`;

/**
 * Binds a Monaco editor to a Y.Text and shares the local cursor through awareness.
 *
 * - Text: y-monaco's MonacoBinding (Monaco edits -> Yjs ops, remote Yjs ops -> Monaco
 *   edits that keep the local cursor in place). We don't give it the awareness instance,
 *   so it doesn't draw cursors itself.
 * - Cursors: ours. The local selection goes out as Yjs relative positions under the spec's
 *   `cursor` field, throttled to 50 ms; remote cursors come back as decorations.
 */
export function bindEditor(options: BindEditorOptions): { destroy: () => void } {
  const { editor, doc, text, awareness, user, fileId } = options;
  const model = editor.getModel();
  if (!model) throw new Error("editor has no model");

  // Yjs indexes and Monaco offsets must count characters the same way. Monaco's default
  // line ending follows the OS, and on Windows "\r\n" counts as 2 characters while the
  // shared text stores "\n" (1): every edit would land one character further off per line.
  // Forcing LF makes all clients agree; Monaco also normalises pasted CRLF to LF.
  model.setEOL(LF);

  const binding = new MonacoBinding(text, model, new Set([editor]));

  const initial: Awareness = {
    user,
    activeFileId: fileId,
    cursor: null,
    viewport: null,
    following: null,
    typingUntil: null,
  };
  awareness.setLocalState(initial);

  // ---- local cursor -> awareness (throttled, coalesced) ----
  const publishCursor = throttle(() => {
    const selection = editor.getSelection();
    if (!selection) return;
    // Monaco: "selection start" is where the selection began (the anchor), "position" is
    // where the caret is now (the head). This holds for backward selections too.
    const anchor = model.getOffsetAt(selection.getSelectionStart());
    const head = model.getOffsetAt(selection.getPosition());
    awareness.setLocalStateField("cursor", toWireCursor(text, anchor, head));
  }, TIMINGS.awarenessThrottleMs);
  const selectionSub = editor.onDidChangeCursorSelection(() => publishCursor());
  const blurSub = editor.onDidBlurEditorText(() => publishCursor.flush());

  // ---- remote cursors -> decorations ----
  const style = document.createElement("style");
  style.dataset.paircode = "cursors";
  document.head.appendChild(style);
  const baseStyle = ensureBaseStyle();
  const decorations = editor.createDecorationsCollection();

  const render = () => {
    const cursors = collectRemoteCursors(awareness.getStates(), doc.clientID, doc, text, fileId);
    style.textContent = cursorCss(cursors);
    decorations.set(
      cursors.flatMap((c) => {
        const head = model.getPositionAt(c.head);
        const caret: IRange = {
          startLineNumber: head.lineNumber,
          startColumn: head.column,
          endLineNumber: head.lineNumber,
          endColumn: head.column,
        };
        const result: MonacoEditor.IModelDeltaDecoration[] = [
          {
            range: caret,
            options: {
              beforeContentClassName: `pc-caret pc-caret-${c.clientId}`,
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
    options.onRemoteCursors?.(cursors);
  };

  awareness.on("change", render);
  // Remote positions are relative: after any text change their absolute offsets move.
  text.observe(render);
  render();

  return {
    destroy() {
      publishCursor.cancel();
      selectionSub.dispose();
      blurSub.dispose();
      awareness.off("change", render);
      text.unobserve(render);
      decorations.clear();
      style.remove();
      baseStyle.release();
      awareness.setLocalStateField("cursor", null);
      binding.destroy();
    },
  };
}

let baseStyleRefs = 0;
let baseStyleEl: HTMLStyleElement | null = null;
function ensureBaseStyle(): { release: () => void } {
  if (!baseStyleEl) {
    baseStyleEl = document.createElement("style");
    baseStyleEl.dataset.paircode = "cursor-base";
    baseStyleEl.textContent = BASE_CSS;
    document.head.appendChild(baseStyleEl);
  }
  baseStyleRefs += 1;
  return {
    release() {
      baseStyleRefs -= 1;
      if (baseStyleRefs === 0) {
        baseStyleEl?.remove();
        baseStyleEl = null;
      }
    },
  };
}
