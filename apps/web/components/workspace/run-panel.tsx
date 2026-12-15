"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { RunController, RunState } from "@/lib/runner/run-controller";
import type { RunResult } from "@/lib/runner/sandbox-client";

export function useRun(run: RunController): RunState {
  return useSyncExternalStore(run.subscribe, run.getState, run.getState);
}

const busy = (state: RunState) => state.phase !== "idle";

/** The Run / Stop button in the top bar. */
export function RunButton(props: {
  run: RunController;
  state: RunState;
  onRun: () => void;
  disabled: boolean;
}) {
  const { run, state, onRun, disabled } = props;
  return busy(state) ? (
    <button
      onClick={() => run.cancel()}
      className="shrink-0 rounded-full border-2 border-coral px-3.5 py-0.5 font-semibold text-coral hover:bg-coral hover:text-white"
    >
      ■ Stop
    </button>
  ) : (
    <button
      onClick={onRun}
      disabled={disabled}
      title={
        disabled
          ? "Python, JavaScript and TypeScript files can run"
          : "Run this file in a sandbox in your browser (Ctrl+Shift+Enter)"
      }
      className="shrink-0 rounded-full bg-butter px-3.5 py-1 font-semibold text-ink shadow-[2px_2px_0_var(--coral)] transition-transform hover:-translate-y-px disabled:bg-neutral-700 disabled:text-neutral-400 disabled:shadow-none"
    >
      ▶ Run
    </button>
  );
}

function describe(result: RunResult): { text: string; tone: string } {
  const secs = (result.ms / 1000).toFixed(result.ms < 10_000 ? 2 : 1);
  switch (result.status) {
    case "ok":
      return { text: `Finished in ${secs} s`, tone: "text-emerald-400" };
    case "error":
      return { text: `Exited with an error after ${secs} s`, tone: "text-red-400" };
    case "timeout":
      return { text: `Stopped: time limit reached (${secs} s)`, tone: "text-amber-400" };
    case "limit":
      return { text: "Stopped: output limit reached (1 MB)", tone: "text-amber-400" };
    case "cancelled":
      return { text: "Stopped", tone: "text-neutral-400" };
    case "failed":
      return { text: result.error ?? "Couldn't run", tone: "text-red-400" };
  }
}

const PHASE_TEXT = {
  compiling: "Compiling…",
  loading: "Starting the interpreter…",
  running: "Running…",
};

/**
 * Output of the last run, in a column right of the editor; it only appears once something
 * runs, and can be closed. Only the person who ran it sees it.
 */
export function RunPanel(props: { run: RunController; state: RunState }) {
  const { run, state } = props;
  const outRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.output]);
  if (!state.open) return null;
  const summary = state.result ? describe(state.result) : null;
  return (
    <section
      className="flex w-[38%] max-w-[640px] min-w-72 shrink-0 flex-col border-l border-neutral-800 bg-night-2"
      aria-label="Run output"
      data-testid="run-panel"
    >
      <header className="flex items-center gap-2 border-b border-neutral-800 px-3 py-2 text-xs">
        <span className="font-medium text-neutral-200">Terminal</span>
        {state.file && (
          <span className="min-w-0 truncate rounded-md bg-neutral-800/70 px-1.5 py-0.5 font-mono text-neutral-400">
            {state.file}
          </span>
        )}
        <span className="ml-auto" />
        <button onClick={() => run.clear()} className="text-neutral-400 hover:text-neutral-200">
          Clear
        </button>
        <button
          onClick={() => run.setOpen(false)}
          className="grid h-5 w-5 place-items-center rounded-md text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
          aria-label="Close output"
        >
          ✕
        </button>
      </header>
      <div className="flex items-center gap-2 border-b border-neutral-800/60 px-3 py-1.5 text-[11px]">
        <span
          className="text-neutral-600"
          title="Code runs in an isolated sandbox in your browser, never on the server. Only you see this output."
        >
          sandboxed · only you see this
        </span>
        <span className="ml-auto truncate" data-testid="run-status">
          {busy(state) ? (
            <span className="text-sky-400">
              {PHASE_TEXT[state.phase as keyof typeof PHASE_TEXT]}
            </span>
          ) : (
            summary && <span className={summary.tone}>{summary.text}</span>
          )}
        </span>
      </div>
      <pre
        ref={outRef}
        className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[13px] leading-5 whitespace-pre-wrap break-words"
        data-testid="run-output"
      >
        {state.output.map((chunk, i) => (
          <span key={i} className={chunk.stream === "stderr" ? "text-red-300" : "text-neutral-200"}>
            {chunk.text}
          </span>
        ))}
      </pre>
    </section>
  );
}
