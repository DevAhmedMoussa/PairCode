"use client";

import { useEffect, useState } from "react";
import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { extensionOf } from "./file-icon";

const LANGUAGES: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript JSX",
  js: "JavaScript",
  jsx: "JavaScript JSX",
  mjs: "JavaScript",
  py: "Python",
  json: "JSON",
  md: "Markdown",
  html: "HTML",
  css: "CSS",
  java: "Java",
  c: "C",
  cpp: "C++",
  go: "Go",
  rs: "Rust",
  sql: "SQL",
  sh: "Shell",
  yml: "YAML",
  yaml: "YAML",
};

type Cursor = { line: number; column: number; selected: number; indent: string };

/** Connection and people on the left; cursor, indentation and language on the right. */
export function StatusBar(props: { controller: WorkspaceController; state: WorkspaceState }) {
  const { controller, state } = props;
  const [cursor, setCursor] = useState<Cursor | null>(null);

  useEffect(() => {
    const editor = controller.editor;
    const update = () => {
      const model = editor.getModel();
      const position = editor.getPosition();
      if (!model || !position) return setCursor(null);
      const selection = editor.getSelection();
      const options = model.getOptions();
      setCursor({
        line: position.lineNumber,
        column: position.column,
        selected: selection ? model.getValueInRange(selection).length : 0,
        indent: options.insertSpaces
          ? `Spaces: ${options.tabSize}`
          : `Tab size: ${options.tabSize}`,
      });
    };
    update();
    const subs = [
      editor.onDidChangeCursorSelection(update),
      editor.onDidChangeModel(update),
      editor.onDidChangeModelOptions(update),
    ];
    return () => subs.forEach((s) => s.dispose());
  }, [controller]);

  const path = state.activeId ? controller.pathOf(state.activeId) : null;
  const online = state.people.length;
  const connected = state.status === "connected";
  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 px-4 text-[11px] text-neutral-500">
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden
          className={`h-1.5 w-1.5 rounded-full ${
            connected ? "bg-sky-400 shadow-[0_0_6px_var(--lagoon)]" : "animate-pulse bg-amber-400"
          }`}
        />
        <span data-testid="status" className={connected ? "" : "text-amber-300"}>
          {state.status}
        </span>
      </span>
      {online > 0 && (
        <span>
          {online} {online === 1 ? "person" : "people"} here
        </span>
      )}
      {state.offlineCopy && <span className="text-amber-300">showing local copy</span>}
      <span className="ml-auto" />
      {path && cursor && (
        <>
          <span>
            Ln {cursor.line}, Col {cursor.column}
            {cursor.selected > 0 && ` (${cursor.selected} selected)`}
          </span>
          <span>{cursor.indent}</span>
          <span>UTF-8 · LF</span>
          <span className="text-neutral-400">{LANGUAGES[extensionOf(path)] ?? "Plain Text"}</span>
        </>
      )}
    </footer>
  );
}
