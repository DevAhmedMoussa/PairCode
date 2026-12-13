/**
 * The editor page's side of the code runner (ADR 0008). Owns one hidden iframe,
 * sandbox="allow-scripts" (opaque origin) on /runner/sandbox, and talks to it with
 * postMessage. Everything coming back is checked: it must come from that iframe's window
 * and have the expected shape. The sandbox can only ever send us output text.
 */

export type RunLanguage = "python" | "javascript";
export type RunStatus = "ok" | "error" | "timeout" | "cancelled" | "limit" | "failed";
export type OutputChunk = { stream: "stdout" | "stderr"; text: string };
export type LintDiagnostic = {
  line: number;
  col: number;
  endLine?: number | null;
  endCol?: number | null;
  message: string;
  severity: "error" | "warning";
};
export type RunResult = { status: RunStatus; ms: number; error?: string };

type Pending = {
  onOutput: (chunk: OutputChunk) => void;
  onStatus: (status: "loading" | "running") => void;
  resolve: (result: RunResult) => void;
};

const RUN_STATUSES: ReadonlySet<string> = new Set([
  "ok",
  "error",
  "timeout",
  "cancelled",
  "limit",
  "failed",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Validates one diagnostic from the sandbox (it is still untrusted input). */
export function readDiagnostic(value: unknown): LintDiagnostic | null {
  if (!isRecord(value)) return null;
  const { line, col, endLine, endCol, message, severity } = value;
  if (typeof line !== "number" || !Number.isInteger(line) || line < 1) return null;
  if (typeof col !== "number" || !Number.isInteger(col) || col < 0) return null;
  if (typeof message !== "string" || message.length > 500) return null;
  if (severity !== "error" && severity !== "warning") return null;
  const optional = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);
  return { line, col, endLine: optional(endLine), endCol: optional(endCol), message, severity };
}

let counter = 0;
const nextId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`;

export class CodeSandbox {
  private readonly frame: HTMLIFrameElement;
  private readonly ready: Promise<void>;
  private readonly runs = new Map<string, Pending>();
  private readonly lints = new Map<string, (diagnostics: LintDiagnostic[]) => void>();
  private readonly onMessage = (event: MessageEvent) => this.receive(event);

  constructor(src = "/runner/sandbox") {
    this.frame = document.createElement("iframe");
    // No allow-same-origin: the page gets an opaque origin (no cookies, storage or DOM
    // access to us). No allow-popups / top-navigation / forms either.
    this.frame.setAttribute("sandbox", "allow-scripts");
    this.frame.setAttribute("aria-hidden", "true");
    this.frame.tabIndex = -1;
    this.frame.style.display = "none";
    this.frame.src = src;
    let markReady: () => void = () => {};
    this.ready = new Promise((resolve) => (markReady = resolve));
    this.markReady = markReady;
    window.addEventListener("message", this.onMessage);
    document.body.appendChild(this.frame);
  }

  private readonly markReady: () => void;

  private receive(event: MessageEvent): void {
    if (event.source !== this.frame.contentWindow || !isRecord(event.data)) return;
    const data = event.data;
    if (data.type === "ready") {
      this.markReady();
      return;
    }
    const id = typeof data.id === "string" ? data.id : null;
    if (!id) return;
    if (data.type === "lint-result") {
      const done = this.lints.get(id);
      if (!done) return;
      this.lints.delete(id);
      const list = Array.isArray(data.diagnostics) ? data.diagnostics : [];
      done(list.slice(0, 500).flatMap((d) => readDiagnostic(d) ?? []));
      return;
    }
    const run = this.runs.get(id);
    if (!run) return;
    if (data.type === "out" && typeof data.text === "string") {
      run.onOutput({ stream: data.stream === "stderr" ? "stderr" : "stdout", text: data.text });
    } else if (data.type === "status" && (data.status === "loading" || data.status === "running")) {
      run.onStatus(data.status);
    } else if (data.type === "done") {
      this.runs.delete(id);
      const status =
        typeof data.status === "string" && RUN_STATUSES.has(data.status) ? data.status : "failed";
      run.resolve({
        status: status as RunStatus,
        ms: typeof data.ms === "number" ? data.ms : 0,
        error: typeof data.error === "string" ? data.error : undefined,
      });
    }
  }

  /** Runs code in a fresh worker inside the sandbox. Returns its id and the outcome. */
  run(
    input: { lang: RunLanguage; code: string; filename: string; timeoutMs?: number },
    handlers: Omit<Pending, "resolve">,
  ): { id: string; result: Promise<RunResult> } {
    const id = nextId();
    const result = new Promise<RunResult>((resolve) => {
      this.runs.set(id, { ...handlers, resolve });
    });
    void this.ready.then(() =>
      this.frame.contentWindow?.postMessage({ type: "run", id, ...input }, "*"),
    );
    return { id, result };
  }

  cancel(id: string): void {
    this.frame.contentWindow?.postMessage({ type: "cancel", id }, "*");
  }

  /** pyflakes diagnostics for Python source. Resolves to [] if the linter can't load. */
  lintPython(code: string): Promise<LintDiagnostic[]> {
    const id = nextId();
    return new Promise((resolve) => {
      this.lints.set(id, resolve);
      void this.ready.then(() =>
        this.frame.contentWindow?.postMessage({ type: "lint", id, code }, "*"),
      );
    });
  }

  destroy(): void {
    window.removeEventListener("message", this.onMessage);
    for (const run of this.runs.values()) run.resolve({ status: "cancelled", ms: 0 });
    for (const done of this.lints.values()) done([]);
    this.runs.clear();
    this.lints.clear();
    this.frame.remove(); // takes every worker inside it down too
  }
}
