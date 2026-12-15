"use client";

import { useEffect, useRef } from "react";
import { currentTheme } from "@/lib/theme";
import type { WorkspaceController } from "@/lib/collab/workspace-controller";
import type { ReviewState } from "@/lib/collab/review-controller";

/**
 * Compares a saved version (left) with the file as it is now (right) in Monaco's diff
 * editor, read-only. "Restore" applies the difference as an ordinary, undoable edit.
 */
export function DiffView(props: {
  controller: WorkspaceController;
  diff: NonNullable<ReviewState["diff"]>;
  path: string;
  readOnly: boolean;
}) {
  const { controller, diff, path, readOnly } = props;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = ref.current;
    const current = controller.session?.activeText();
    if (!container || current === null || current === undefined) return;
    const { monaco } = controller;
    const language = controller.editor.getModel()?.getLanguageId() ?? "plaintext";
    // Separate throwaway models: the live model stays bound to Yjs only.
    const original = monaco.editor.createModel(diff.text, language);
    const modified = monaco.editor.createModel(current, language);
    // Its own element: a previous diff editor may still be finishing (see the cleanup).
    const host = document.createElement("div");
    host.style.position = "absolute";
    host.style.inset = "0";
    container.appendChild(host);
    const editor = monaco.editor.createDiffEditor(host, {
      theme: `paircode-${currentTheme()}`, // defined in lib/monaco/setup.ts
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      renderSideBySide: true,
      minimap: { enabled: false },
    });
    editor.setModel({ original, modified });
    const dispose = () => {
      editor.dispose();
      host.remove();
      original.dispose();
      modified.dispose();
    };
    return () => {
      // Disposing while the worker is still computing the diff makes Monaco reject with
      // "no diff result available": wait for the result (or give up after 5 s).
      if (editor.getLineChanges() !== null) return dispose();
      const done = editor.onDidUpdateDiff(() => {
        done.dispose();
        clearTimeout(timer);
        dispose();
      });
      const timer = setTimeout(() => {
        done.dispose();
        dispose();
      }, 5_000);
    };
  }, [controller, diff]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && controller.review.closeDiff();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [controller]);

  return (
    <div
      role="dialog"
      aria-label="Compare version"
      data-testid="diff-view"
      className="absolute inset-0 z-40 flex flex-col bg-night"
    >
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-neutral-800 px-3 text-xs">
        <span className="font-medium">{diff.label ?? "Automatic snapshot"}</span>
        <span className="text-neutral-500">
          {new Date(diff.createdAt).toLocaleString()} · {path}
        </span>
        <span className="text-neutral-500">left: that version · right: now</span>
        <div className="ml-auto flex gap-2">
          {!readOnly && (
            <button
              type="button"
              data-testid="restore-version"
              onClick={() => controller.review.restore()}
              className="rounded bg-lagoon px-2.5 py-1 font-medium text-on-accent hover:brightness-110"
            >
              Restore this version
            </button>
          )}
          <button
            type="button"
            onClick={() => controller.review.closeDiff()}
            className="rounded border border-neutral-700 px-2.5 py-1 hover:border-neutral-500"
          >
            Close
          </button>
        </div>
      </div>
      <div ref={ref} className="relative min-h-0 flex-1" />
    </div>
  );
}
