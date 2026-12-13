import type * as Monaco from "monaco-editor/editor/editor.api.js";
import type { CodeSandbox } from "./sandbox-client";
import { markerRange } from "./languages";

const OWNER = "pyflakes";
const DELAY_MS = 400;

/**
 * Red and yellow squiggles for every Python model (ADR 0008): pyflakes runs in the runner
 * sandbox, never on the page. Each browser checks its own copy; nothing is synced.
 * Returns a function that stops watching and clears the markers.
 */
export function watchPythonDiagnostics(
  monaco: typeof Monaco,
  sandbox: () => CodeSandbox,
): () => void {
  const watched = new Map<string, () => void>();

  const watch = (model: Monaco.editor.ITextModel) => {
    const key = model.uri.toString();
    if (watched.has(key) || model.isDisposed()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = async () => {
      timer = null;
      const version = model.getVersionId();
      const diagnostics = await sandbox().lintPython(model.getValue());
      // Typing since we started schedules another check; don't show stale squiggles.
      if (model.isDisposed() || model.getVersionId() !== version || !watched.has(key)) return;
      monaco.editor.setModelMarkers(
        model,
        OWNER,
        diagnostics.map((d) => ({
          ...markerRange(
            d,
            model.getLineCount(),
            (line) => model.getLineLength(line),
            (line, column) =>
              model.getWordAtPosition({ lineNumber: line, column })?.endColumn ?? null,
          ),
          message: d.message,
          severity:
            d.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
          source: "pyflakes",
        })),
      );
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void check(), DELAY_MS);
    };
    const sub = model.onDidChangeContent(schedule);
    watched.set(key, () => {
      sub.dispose();
      if (timer) clearTimeout(timer);
      if (!model.isDisposed()) monaco.editor.setModelMarkers(model, OWNER, []);
    });
    schedule();
  };

  const unwatch = (model: Monaco.editor.ITextModel) => {
    const key = model.uri.toString();
    watched.get(key)?.();
    watched.delete(key);
  };

  const consider = (model: Monaco.editor.ITextModel) =>
    model.getLanguageId() === "python" ? watch(model) : unwatch(model);

  monaco.editor.getModels().forEach(consider);
  const subs = [
    monaco.editor.onDidCreateModel(consider),
    monaco.editor.onDidChangeModelLanguage(({ model }) => consider(model)),
    monaco.editor.onWillDisposeModel(unwatch),
  ];
  return () => {
    subs.forEach((s) => s.dispose());
    for (const stop of watched.values()) stop();
    watched.clear();
  };
}
