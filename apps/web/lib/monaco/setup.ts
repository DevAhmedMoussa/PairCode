// Monaco core only: editing, cursors and decorations, without the language services and
// LSP client the full `monaco-editor` entry pulls in. Syntax highlighting is opt-in, per
// language (each registration is tiny; its tokenizer loads when a file needs it).
import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/python/register.js";
import "monaco-editor/languages/definitions/go/register.js";
import "monaco-editor/languages/definitions/rust/register.js";
import "monaco-editor/languages/definitions/java/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/sql/register.js";
// Real diagnostics (red squiggles), completions and hovers for TypeScript and JavaScript.
// Python diagnostics come from pyflakes in the runner sandbox (lib/runner/python-diagnostics.ts).
import {
  getTypeScriptWorker,
  javascriptDefaults,
  typescriptDefaults,
} from "monaco-editor/languages/features/typescript/register.js";

let configured = false;

/** The workspace's Monaco theme ("Night", see app/globals.css). */
export const EDITOR_THEME = "paircode-night";

export function setupMonaco(): typeof monaco {
  if (!configured) {
    configured = true;
    self.MonacoEnvironment = {
      getWorker: (_id: string, label: string) =>
        label === "typescript" || label === "javascript"
          ? new Worker(new URL("./ts.worker.ts", import.meta.url), { type: "module" })
          : new Worker(new URL("./editor.worker.ts", import.meta.url), { type: "module" }),
    };
    const compilerOptions = {
      allowNonTsExtensions: true,
      allowJs: true,
      // Type-check .js files too, so `cout << "hi"` in a .js file is flagged.
      checkJs: true,
      target: 99, // ESNext
      // Every file is its own module: two files declaring `const x` don't clash.
      moduleDetection: 3, // Force
      module: 1, // CommonJS: what the runner can execute after compiling TypeScript
      // Code runs in a Web Worker. (The compiler API takes lib file names, not tsconfig names.)
      lib: ["lib.esnext.d.ts", "lib.webworker.d.ts"],
      strict: true,
    };
    monaco.editor.defineTheme(EDITOR_THEME, {
      base: "vs-dark",
      inherit: true,
      rules: [
        { token: "comment", foreground: "7a76a8", fontStyle: "italic" },
        { token: "keyword", foreground: "ff8597" },
        { token: "string", foreground: "5fe0cf" },
        { token: "number", foreground: "ffd23f" },
        { token: "type", foreground: "b7a8ff" },
      ],
      colors: {
        "editor.background": "#15132b",
        "editor.foreground": "#e9e7ff",
        "editor.lineHighlightBackground": "#1e1b3a",
        "editor.lineHighlightBorder": "#00000000",
        "editor.selectionBackground": "#ff5a6e44",
        "editor.inactiveSelectionBackground": "#ff5a6e22",
        "editorCursor.foreground": "#ff5a6e",
        "editorLineNumber.foreground": "#4d4978",
        "editorLineNumber.activeForeground": "#d6d3f5",
        "editorIndentGuide.background1": "#2d2950",
        "editorGutter.background": "#15132b",
        "editorWidget.background": "#1e1b3a",
        "editorWidget.border": "#35315e",
        "editorHoverWidget.background": "#1e1b3a",
        "editorHoverWidget.border": "#35315e",
        "editorSuggestWidget.background": "#1e1b3a",
        "editorSuggestWidget.border": "#35315e",
        "editorSuggestWidget.selectedBackground": "#2d2950",
        "editorError.foreground": "#ff5a6e",
        "editorWarning.foreground": "#ffd23f",
        "scrollbarSlider.background": "#35315e88",
        "scrollbarSlider.hoverBackground": "#423e6c",
        "diffEditor.insertedTextBackground": "#14b8a62e",
        "diffEditor.removedTextBackground": "#ff5a6e2e",
      },
    });
    // The editor font comes from next/font; re-measure once it has loaded.
    void document.fonts?.ready.then(() => monaco.editor.remeasureFonts());
    typescriptDefaults.setCompilerOptions(compilerOptions);
    javascriptDefaults.setCompilerOptions({ ...compilerOptions, strict: false });
    javascriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
    });
  }
  return monaco;
}

/** Compiles an open TypeScript model to JavaScript for the runner (type errors don't block). */
export async function compileTypeScript(uri: monaco.Uri): Promise<string> {
  const getWorker = await getTypeScriptWorker();
  const worker = await getWorker(uri);
  const output = await worker.getEmitOutput(uri.toString());
  const js = output.outputFiles.find((f) => f.name.endsWith(".js"));
  if (!js) throw new Error("no JavaScript output");
  return js.text;
}
