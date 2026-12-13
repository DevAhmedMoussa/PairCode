// PairCode runner worker (ADR 0008). Runs INSIDE the sandbox iframe (opaque origin, strict
// CSP), in a Web Worker, so user code can't block a page, read cookies or reach our API.
// One worker = one job kind:
//   - "python-run":  one run of user Python code (fresh interpreter, killed afterwards)
//   - "python-lint": pyflakes over Python source; never executes user code
//   - "js-run":      one run of user JavaScript
// Protocol (with sandbox.js): we post {type:"ready"} once loaded, then receive
// {type:"run", code, filename} or {type:"lint", id, code}, and post
// {type:"out", stream, text}, {type:"done", ok, error?} or {type:"lint-result", id, diagnostics}.
/* eslint-disable */
"use strict";

const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const params = new URLSearchParams(self.name);
const KIND = params.get("kind");
const ASSETS = params.get("assets"); // https://<web origin>/runner/

const post = (message) => self.postMessage(message);
const out = (stream, text) => post({ type: "out", stream, text: String(text) });

function describeError(err) {
  if (err && typeof err === "object") {
    // Pyodide's PythonError.message is the full Python traceback.
    if (err.type && typeof err.message === "string") return err.message;
    if (err.stack) return String(err.stack);
    if (err.message) return String(err.message);
  }
  return String(err);
}

async function loadPython() {
  importScripts(PYODIDE_BASE + "pyodide.js");
   
  return loadPyodide({ indexURL: PYODIDE_BASE });
}

// ---------- Python: run ----------

async function startPythonRun() {
  const py = await loadPython();
  py.setStdout({ batched: (s) => out("stdout", s + "\n") });
  py.setStderr({ batched: (s) => out("stderr", s + "\n") });
  // input() would need cross-origin isolation (SharedArrayBuffer) to block on the page.
  py.runPython(`
import builtins
def _no_input(prompt=""):
    raise RuntimeError("input() isn't supported in the browser runner yet")
builtins.input = _no_input
`);
  // Run user code through a helper so tracebacks show only the user's own frames.
  py.runPython(`
import sys, traceback
def _paircode_run(code, filename):
    try:
        exec(compile(code, filename, "exec"), {"__name__": "__main__", "__file__": filename})
    except SystemExit as e:
        return e.code in (None, 0)
    except BaseException:
        kind, value, tb = sys.exc_info()
        traceback.print_exception(kind, value, tb.tb_next)  # drop _paircode_run's frame
        return False
    return True
`);
  const runUserCode = py.globals.get("_paircode_run");
  post({ type: "ready" });
  self.onmessage = ({ data }) => {
    if (!data || data.type !== "run") return;
    try {
      const ok = runUserCode(String(data.code), String(data.filename || "main.py"));
      py.runPython("import sys; sys.stdout.flush(); sys.stderr.flush()"); // a last line without "\n"
      post({ type: "done", ok: Boolean(ok) });
    } catch (err) {
      out("stderr", describeError(err));
      post({ type: "done", ok: false });
    }
  };
}

// ---------- Python: lint with pyflakes ----------

const LINT_SCRIPT = `
import ast, json
from pyflakes import checker, messages

def _lint(source):
    try:
        tree = ast.parse(source, filename="<file>")
    except SyntaxError as e:
        return json.dumps([{"line": e.lineno or 1, "col": (e.offset or 1) - 1,
                            "endLine": e.end_lineno, "endCol": (e.end_offset - 1) if e.end_offset else None,
                            "message": e.msg, "severity": "error"}])
    w = checker.Checker(tree, filename="<file>")
    out = []
    for m in w.messages:
        severity = "error" if isinstance(m, (messages.UndefinedName, messages.UndefinedLocal,
            messages.UndefinedExport, messages.ReturnOutsideFunction,
            messages.YieldOutsideFunction, messages.ContinueOutsideLoop,
            messages.BreakOutsideLoop, messages.DuplicateArgument)) else "warning"
        out.append({"line": m.lineno, "col": getattr(m, "col", 0), "message": m.message % m.message_args,
                    "severity": severity})
    return json.dumps(out)
`;

async function startPythonLint() {
  const py = await loadPython();
  await py.loadPackage(ASSETS + "pyflakes-4.1.0-py2.py3-none-any.whl");
  py.runPython(LINT_SCRIPT);
  const lint = py.globals.get("_lint");
  post({ type: "ready" });
  self.onmessage = ({ data }) => {
    if (!data || data.type !== "lint") return;
    let diagnostics = [];
    try {
      diagnostics = JSON.parse(lint(String(data.code)));
    } catch (err) {
      diagnostics = [];
    }
    post({ type: "lint-result", id: data.id, diagnostics });
  };
}

// ---------- JavaScript: run ----------

function startJsRun() {
  const format = (args) =>
    args
      .map((a) => {
        if (typeof a === "string") return a;
        try {
          return typeof a === "object" ? JSON.stringify(a) : String(a);
        } catch {
          return String(a);
        }
      })
      .join(" ");
  console.log = console.info = console.debug = (...a) => out("stdout", format(a) + "\n");
  console.error = console.warn = (...a) => out("stderr", format(a) + "\n");
  post({ type: "ready" });
  self.onmessage = async ({ data }) => {
    if (!data || data.type !== "run") return;
    try {
      // Top-level await works because the code becomes an async function body.
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      // Compiled TypeScript is CommonJS: give it `exports`/`module`; there are no packages.
      const module = { exports: {} };
      const require = (name) => {
        throw new Error(`require("${name}"): packages aren't available in the browser runner`);
      };
      await new AsyncFunction("exports", "module", "require", String(data.code))(
        module.exports,
        module,
        require,
      );
      post({ type: "done", ok: true });
    } catch (err) {
      out("stderr", describeError(err) + "\n");
      post({ type: "done", ok: false });
    }
  };
}

const start = {
  "python-run": startPythonRun,
  "python-lint": startPythonLint,
  "js-run": startJsRun,
}[KIND];
if (!start) {
  post({ type: "fatal", error: "unknown worker kind" });
} else {
  Promise.resolve()
    .then(start)
    .catch((err) => post({ type: "fatal", error: describeError(err) }));
}
