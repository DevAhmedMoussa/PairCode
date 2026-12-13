// PairCode runner sandbox controller (ADR 0008). This page is loaded in an iframe with
// sandbox="allow-scripts" (no allow-same-origin): it has an opaque origin, no cookies,
// no storage, no access to the editor page, and a CSP that only lets it reach the Pyodide
// CDN and our /runner/ assets. It never runs user code itself: every run gets a fresh
// Web Worker (worker.js), which is killed on timeout, on too much output, or when done.
//
// Messages from the editor page (validated: they must come from our parent window):
//   {type:"run", id, lang:"python"|"javascript", code, filename, timeoutMs}
//   {type:"cancel", id}
//   {type:"lint", id, code}        (Python diagnostics with pyflakes)
// Messages to the editor page:
//   {type:"ready"}, {type:"status", id, status:"loading"|"running"},
//   {type:"out", id, stream, text}, {type:"done", id, status:"ok"|"error"|"timeout"|"cancelled"|"limit"|"failed", ms, error?},
//   {type:"lint-result", id, diagnostics}
 
"use strict";

const ASSETS = new URL(".", document.currentScript.src).href; // https://<web>/runner/
const MAX_OUTPUT = 1024 * 1024; // characters per run
const MAX_TIMEOUT = 60_000;

// Only our parent may talk to us. Its origin is enforced by frame-ancestors in the CSP;
// replies carry only the output of code the parent itself sent.
const toParent = (message) => window.parent.postMessage(message, "*");

function spawn(kind) {
  // Workers must be same-origin with this (opaque-origin) page, so bootstrap from a blob
  // that imports our script. The blob inherits this page's CSP.
  const bootstrap = new Blob([`importScripts(${JSON.stringify(ASSETS + "worker.js")});`], {
    type: "text/javascript",
  });
  const url = URL.createObjectURL(bootstrap);
  const name = new URLSearchParams({ kind, assets: ASSETS }).toString();
  const worker = new Worker(url, { name });
  URL.revokeObjectURL(url);
  const ready = new Promise((resolve, reject) => {
    const onMessage = ({ data }) => {
      if (data?.type === "ready") {
        worker.removeEventListener("message", onMessage);
        resolve(worker);
      } else if (data?.type === "fatal") {
        worker.removeEventListener("message", onMessage);
        worker.terminate();
        reject(new Error(data.error));
      }
    };
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", (e) => {
      worker.terminate();
      reject(new Error(e.message || "worker failed to start"));
    });
  });
  return ready;
}

// ---------- runs ----------

// A warm Python interpreter for the next run (loading Pyodide takes a few seconds).
// Each one runs exactly once, then is thrown away.
let warmPython = null;
const takePython = () => {
  const next = warmPython ?? spawn("python-run");
  warmPython = null;
  return next;
};
const prewarmPython = () => {
  if (!warmPython) {
    warmPython = spawn("python-run");
    warmPython.catch(() => (warmPython = null));
  }
};

let current = null; // { id, worker, timer, finish }

async function run({ id, lang, code, filename, timeoutMs }) {
  if (current) current.finish("cancelled");
  const job = { id, worker: null, timer: null, done: false, chars: 0, started: 0 };
  current = job;
  job.finish = (status, error) => {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    job.worker?.terminate();
    if (current === job) current = null;
    toParent({ type: "done", id, status, ms: job.started ? Date.now() - job.started : 0, error });
    if (lang === "python") prewarmPython();
  };

  toParent({ type: "status", id, status: "loading" });
  let worker;
  try {
    worker = await (lang === "python" ? takePython() : spawn("js-run"));
  } catch (err) {
    return job.finish("failed", String(err?.message ?? err));
  }
  if (job.done) return worker.terminate(); // cancelled while loading
  job.worker = worker;

  worker.onmessage = ({ data }) => {
    if (job.done || !data) return;
    if (data.type === "out") {
      const text = String(data.text);
      job.chars += text.length;
      if (job.chars > MAX_OUTPUT) {
        toParent({ type: "out", id, stream: "stderr", text: "\n[output limit reached: 1 MB]\n" });
        return job.finish("limit");
      }
      toParent({ type: "out", id, stream: data.stream === "stderr" ? "stderr" : "stdout", text });
    } else if (data.type === "done") {
      job.finish(data.ok ? "ok" : "error");
    }
  };
  worker.onerror = (e) => job.finish("error", e.message);

  // The clock starts once the interpreter is ready: loading time isn't the code's fault.
  const limit = Math.min(Math.max(Number(timeoutMs) || 10_000, 1_000), MAX_TIMEOUT);
  job.started = Date.now();
  job.timer = setTimeout(() => job.finish("timeout"), limit);
  toParent({ type: "status", id, status: "running" });
  worker.postMessage({ type: "run", code: String(code), filename: String(filename || "main") });
}

// ---------- Python diagnostics ----------

let linter = null;
function lint({ id, code }) {
  if (!linter) {
    linter = spawn("python-lint");
    linter.catch(() => (linter = null));
  }
  linter
    .then((worker) => {
      const onMessage = ({ data }) => {
        if (data?.type !== "lint-result" || data.id !== id) return;
        worker.removeEventListener("message", onMessage);
        toParent({
          type: "lint-result",
          id,
          diagnostics: Array.isArray(data.diagnostics) ? data.diagnostics : [],
        });
      };
      worker.addEventListener("message", onMessage);
      worker.postMessage({ type: "lint", id, code: String(code) });
    })
    .catch(() =>
      toParent({ type: "lint-result", id, diagnostics: [], error: "linter unavailable" }),
    );
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || typeof data !== "object" || typeof data.id !== "string") return;
  if (data.type === "run" && (data.lang === "python" || data.lang === "javascript")) void run(data);
  else if (data.type === "cancel" && current?.id === data.id) current.finish("cancelled");
  else if (data.type === "lint") lint(data);
});

toParent({ type: "ready" });
