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
        { token: "comment", foreground: "6b727b", fontStyle: "italic" },
        { token: "keyword", foreground: "c6a0f6" },
        { token: "string", foreground: "a6e3a1" },
        { token: "number", foreground: "f5a97f" },
        { token: "type", foreground: "7dd3c0" },
        { token: "identifier.function", foreground: "8ab4f8" },
        { token: "tag", foreground: "8ab4f8" },
        { token: "annotation", foreground: "f5a97f" },
        { token: "delimiter", foreground: "8d949d" },
      ],
      colors: {
        "editor.background": "#17191d",
        "editor.foreground": "#e3e6ea",
        "editor.lineHighlightBackground": "#1d2024",
        "editor.lineHighlightBorder": "#00000000",
        "editor.selectionBackground": "#5fe0b833",
        "editor.inactiveSelectionBackground": "#5fe0b81a",
        "editorCursor.foreground": "#5fe0b8",
        "editorLineNumber.foreground": "#454a52",
        "editorLineNumber.activeForeground": "#b6bcc4",
        "editorIndentGuide.background1": "#26292e",
        "editorIndentGuide.activeBackground1": "#3a3f46",
        "editorGutter.background": "#17191d",
        "editorWidget.background": "#1d2024",
        "editorWidget.border": "#2f3338",
        "editorHoverWidget.background": "#1d2024",
        "editorHoverWidget.border": "#2f3338",
        "editorSuggestWidget.background": "#1d2024",
        "editorSuggestWidget.border": "#2f3338",
        "editorSuggestWidget.selectedBackground": "#282c31",
        "editorBracketMatch.background": "#5fe0b81f",
        "editorBracketMatch.border": "#5fe0b855",
        "editorError.foreground": "#ff6b7a",
        "editorWarning.foreground": "#f5c26b",
        "scrollbarSlider.background": "#ffffff1a",
        "scrollbarSlider.hoverBackground": "#ffffff2a",
        "scrollbarSlider.activeBackground": "#ffffff38",
        "scrollbar.shadow": "#00000000",
        "diffEditor.insertedTextBackground": "#5fe0b82e",
        "diffEditor.removedTextBackground": "#ff6b7a2e",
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
