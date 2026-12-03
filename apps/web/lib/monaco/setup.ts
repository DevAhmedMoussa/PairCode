// Monaco core only: editing, cursors and decorations, without the language services and
// LSP client the full `monaco-editor` entry pulls in. Language highlighting is opt-in.
import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/languages/definitions/typescript/register.js";

let configured = false;

export function setupMonaco(): typeof monaco {
  if (!configured) {
    configured = true;
    self.MonacoEnvironment = {
      getWorker: () =>
        new Worker(new URL("./editor.worker.ts", import.meta.url), { type: "module" }),
    };
  }
  return monaco;
}
