// Monaco's TypeScript/JavaScript language service (diagnostics, completions, hovers).
// Bundled from this local file so Turbopack emits it as its own worker chunk; it only
// loads once a .ts or .js file is opened.
import "monaco-editor/languages/features/typescript/ts.worker.js";
