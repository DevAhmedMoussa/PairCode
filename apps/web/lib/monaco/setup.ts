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

import { ACCENTS, THEME_EVENT, currentAccent, currentTheme } from "@/lib/theme";

let configured = false;

/** A darker shade of a #rrggbb colour (the cursor on white needs more contrast). */
function deepen(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => Math.round(((n >> shift) & 255) * 0.72);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, "0")}`;
}

/** The Monaco theme matching the app's theme (app/globals.css, lib/theme.ts). */
export function editorTheme(): string {
  return `paircode-${currentTheme()}`;
}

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
    // Dark and Bright take the accent colour (Settings → Color) for the cursor and
    // selection, so they are redefined whenever it changes.
    const defineTinted = () => {
      const a = ACCENTS[currentAccent()];
      monaco.editor.defineTheme("paircode-dark", {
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
          "editor.selectionBackground": `${a.dark}33`,
          "editor.inactiveSelectionBackground": `${a.dark}1a`,
          "editorCursor.foreground": `${a.dark}`,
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
          "editorBracketMatch.background": `${a.dark}1f`,
          "editorBracketMatch.border": `${a.dark}55`,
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
      monaco.editor.defineTheme("paircode-bright", {
        base: "vs",
        inherit: true,
        rules: [
          { token: "comment", foreground: "8a919a", fontStyle: "italic" },
          { token: "keyword", foreground: "7a3fc4" },
          { token: "string", foreground: "2f7d32" },
          { token: "number", foreground: "b5551c" },
          { token: "type", foreground: "0d7f73" },
          { token: "identifier.function", foreground: "2a5bc7" },
          { token: "tag", foreground: "2a5bc7" },
          { token: "annotation", foreground: "b5551c" },
          { token: "delimiter", foreground: "5f666f" },
        ],
        colors: {
          "editor.background": "#ffffff",
          "editor.foreground": "#1a1d21",
          "editor.lineHighlightBackground": "#f4f6f8",
          "editor.lineHighlightBorder": "#00000000",
          "editor.selectionBackground": `${a.bright}33`,
          "editor.inactiveSelectionBackground": `${a.bright}1a`,
          "editorCursor.foreground": deepen(a.bright),
          "editorLineNumber.foreground": "#b4bac1",
          "editorLineNumber.activeForeground": "#424850",
          "editorIndentGuide.background1": "#eceef1",
          "editorIndentGuide.activeBackground1": "#c4c9cf",
          "editorGutter.background": "#ffffff",
          "editorWidget.background": "#ffffff",
          "editorWidget.border": "#dfe2e7",
          "editorSuggestWidget.background": "#ffffff",
          "editorSuggestWidget.border": "#dfe2e7",
          "editorSuggestWidget.selectedBackground": "#eef1f4",
          "editorError.foreground": "#c8243e",
          "editorWarning.foreground": "#b5741c",
          "scrollbarSlider.background": "#0000001a",
          "scrollbarSlider.hoverBackground": "#0000002a",
          "scrollbar.shadow": "#00000000",
          "diffEditor.insertedTextBackground": "#2cc49526",
          "diffEditor.removedTextBackground": "#d2425a22",
        },
      });
    };
    defineTinted();
    // Focus: a black, plain UI, but the code itself keeps colour so it is easy to read.
    monaco.editor.defineTheme("paircode-focus", {
      base: "vs-dark",
      inherit: false,
      rules: [
        { token: "", foreground: "e3e3e3" },
        { token: "comment", foreground: "6b6b6b", fontStyle: "italic" },
        { token: "keyword", foreground: "cba6f7", fontStyle: "bold" },
        { token: "string", foreground: "a6e3a1" },
        { token: "string.escape", foreground: "f5c2e7" },
        { token: "regexp", foreground: "f5c2e7" },
        { token: "number", foreground: "fab387" },
        { token: "type", foreground: "89dceb" },
        { token: "identifier.function", foreground: "89b4fa" },
        { token: "tag", foreground: "89b4fa" },
        { token: "attribute.name", foreground: "f9e2af" },
        { token: "annotation", foreground: "fab387" },
        { token: "delimiter", foreground: "8a8a8a" },
      ],
      colors: {
        "editor.background": "#000000",
        "editor.foreground": "#d4d4d4",
        "editor.lineHighlightBackground": "#0d0d0d",
        "editor.lineHighlightBorder": "#00000000",
        "editor.selectionBackground": "#ffffff2e",
        "editor.inactiveSelectionBackground": "#ffffff17",
        "editorCursor.foreground": "#ffffff",
        "editorLineNumber.foreground": "#3d3d3d",
        "editorLineNumber.activeForeground": "#a3a3a3",
        "editorIndentGuide.background1": "#1a1a1a",
        "editorIndentGuide.activeBackground1": "#333333",
        "editorGutter.background": "#000000",
        "editorWidget.background": "#0a0a0a",
        "editorWidget.border": "#262626",
        "editorSuggestWidget.background": "#0a0a0a",
        "editorSuggestWidget.border": "#262626",
        "editorSuggestWidget.selectedBackground": "#1f1f1f",
        "editorBracketHighlight.foreground1": "#f9e2af",
        "editorBracketHighlight.foreground2": "#cba6f7",
        "editorBracketHighlight.foreground3": "#89b4fa",
        "editorBracketHighlight.foreground4": "#f9e2af",
        "editorBracketHighlight.foreground5": "#cba6f7",
        "editorBracketHighlight.foreground6": "#89b4fa",
        "editorBracketMatch.background": "#ffffff14",
        "editorBracketMatch.border": "#ffffff40",
        "editorError.foreground": "#f28b9b",
        "editorWarning.foreground": "#e5b567",
        "scrollbarSlider.background": "#ffffff1a",
        "scrollbarSlider.hoverBackground": "#ffffff2a",
        "scrollbar.shadow": "#00000000",
        "diffEditor.insertedTextBackground": "#ffffff1f",
        "diffEditor.removedTextBackground": "#ffffff0d",
      },
    });
    // Settings can switch the theme while the editor is open.
    window.addEventListener(THEME_EVENT, () => {
      defineTinted();
      monaco.editor.setTheme(editorTheme());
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
