import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { runnableFor } from "./languages";
import type { CodeSandbox, OutputChunk, RunResult } from "./sandbox-client";

export type RunState = {
  open: boolean;
  phase: "idle" | "compiling" | "loading" | "running";
  /** The file the output came from (the run uses its text at the moment Run was pressed). */
  file: string | null;
  output: OutputChunk[];
  result: RunResult | null;
};

export type RunSource = { fileId: string; path: string; text: string };

const TIMEOUT_MS = 10_000;

/**
 * The Run button and output panel's logic (ADR 0008). Code runs in the sandbox iframe,
 * in the browser of whoever pressed Run; output is only shown to them.
 */
export class RunController {
  private state: RunState = { open: false, phase: "idle", file: null, output: [], result: null };
  private readonly subscribers = new Set<() => void>();
  private currentId: string | null = null;
  private generation = 0;

  constructor(
    private readonly monaco: typeof Monaco,
    private readonly sandbox: () => CodeSandbox,
    private readonly compileTs: (uri: Monaco.Uri) => Promise<string>,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  };

  readonly getState = (): RunState => this.state;

  private set(patch: Partial<RunState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.subscribers) listener();
  }

  private append(chunk: OutputChunk): void {
    const output = this.state.output.slice();
    const last = output[output.length - 1];
    if (last && last.stream === chunk.stream) {
      output[output.length - 1] = { stream: last.stream, text: last.text + chunk.text };
    } else {
      output.push(chunk);
    }
    this.set({ output });
  }

  async run(source: RunSource): Promise<void> {
    const kind = runnableFor(source.path);
    this.cancel();
    const generation = ++this.generation;
    this.set({ open: true, phase: "idle", file: source.path, output: [], result: null });
    if (!kind) {
      this.set({
        result: {
          status: "failed",
          ms: 0,
          error: "Only Python, JavaScript and TypeScript files can run in the browser.",
        },
      });
      return;
    }

    let code = source.text;
    if (kind === "typescript") {
      this.set({ phase: "compiling" });
      const model = this.monaco.editor
        .getModels()
        .find((m) => m.uri.authority === "paircode" && m.uri.path.startsWith(`/${source.fileId}/`));
      try {
        if (!model) throw new Error("the file isn't open");
        code = await this.compileTs(model.uri);
      } catch (err) {
        if (generation !== this.generation) return;
        this.set({
          phase: "idle",
          result: { status: "failed", ms: 0, error: `Couldn't compile: ${String(err)}` },
        });
        return;
      }
      if (generation !== this.generation) return;
    }

    const { id, result } = this.sandbox().run(
      {
        lang: kind === "python" ? "python" : "javascript",
        code,
        filename: source.path,
        timeoutMs: TIMEOUT_MS,
      },
      {
        onOutput: (chunk) => {
          if (this.currentId === id) this.append(chunk);
        },
        onStatus: (phase) => {
          if (this.currentId === id) this.set({ phase });
        },
      },
    );
    this.currentId = id;
    this.set({ phase: "loading" });
    const outcome = await result;
    if (this.currentId !== id) return;
    this.currentId = null;
    this.set({ phase: "idle", result: outcome });
  }

  cancel(): void {
    this.generation++;
    if (this.currentId) {
      this.sandbox().cancel(this.currentId);
      // The sandbox answers with "cancelled"; show it right away.
      this.currentId = null;
      this.set({ phase: "idle", result: { status: "cancelled", ms: 0 } });
    } else if (this.state.phase === "compiling") {
      this.set({ phase: "idle" });
    }
  }

  clear(): void {
    this.set({ output: [], result: null });
  }

  setOpen(open: boolean): void {
    this.set({ open });
  }
}
