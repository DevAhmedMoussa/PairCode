import { describe, expect, it } from "vitest";
import { markerRange, runnableFor } from "../lib/runner/languages";
import { readDiagnostic } from "../lib/runner/sandbox-client";
import { publicOrigin, runnerCsp } from "../lib/server/runner-csp";

describe("runnableFor", () => {
  it("maps extensions to runners, case-insensitively", () => {
    expect(runnableFor("src/main.py")).toBe("python");
    expect(runnableFor("APP.JS")).toBe("javascript");
    expect(runnableFor("a/b.mjs")).toBe("javascript");
    expect(runnableFor("index.ts")).toBe("typescript");
    for (const path of ["main.cpp", "README.md", "Makefile", "py", "x.py.txt"]) {
      expect(runnableFor(path), path).toBeNull();
    }
  });
});

describe("markerRange", () => {
  const lines = ["print('hi')", 'cout<<"hi";'];
  const len = (n: number) => lines[n - 1]!.length;
  const word = (_line: number, column: number) => (column === 1 ? 5 : null);

  it("converts 0-based columns and underlines the word when no end is given", () => {
    expect(markerRange({ line: 2, col: 0 }, 2, len, word)).toEqual({
      startLineNumber: 2,
      startColumn: 1,
      endLineNumber: 2,
      endColumn: 5,
    });
  });

  it("uses an explicit end, and clamps lines and columns into the document", () => {
    expect(markerRange({ line: 1, col: 2, endLine: 1, endCol: 6 }, 2, len, word)).toMatchObject({
      startColumn: 3,
      endColumn: 7,
    });
    const past = markerRange({ line: 99, col: 500 }, 2, len, () => null);
    expect(past.startLineNumber).toBe(2);
    expect(past.startColumn).toBe(len(2) + 1);
    expect(past.endColumn).toBe(len(2) + 2); // still at least one character wide
  });
});

describe("readDiagnostic (sandbox output is untrusted)", () => {
  it("keeps well-formed diagnostics", () => {
    expect(
      readDiagnostic({ line: 2, col: 0, message: "undefined name 'cout'", severity: "error" }),
    ).toEqual({
      line: 2,
      col: 0,
      endLine: null,
      endCol: null,
      message: "undefined name 'cout'",
      severity: "error",
    });
  });

  it("drops anything malformed", () => {
    for (const bad of [
      null,
      "x",
      { line: 0, col: 0, message: "m", severity: "error" },
      { line: 1.5, col: 0, message: "m", severity: "error" },
      { line: 1, col: -1, message: "m", severity: "error" },
      { line: 1, col: 0, message: 5, severity: "error" },
      { line: 1, col: 0, message: "m", severity: "info" },
      { line: 1, col: 0, message: "x".repeat(501), severity: "error" },
    ]) {
      expect(readDiagnostic(bad)).toBeNull();
    }
  });
});

describe("runner sandbox CSP", () => {
  const csp = runnerCsp("https://paircode-web.onrender.com");

  it("allows no network except our runner assets and the pinned Pyodide CDN path", () => {
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(
      "connect-src https://paircode-web.onrender.com/runner/ https://cdn.jsdelivr.net/pyodide/v314.0.8/full/;",
    );
    expect(csp).not.toMatch(/connect-src[^;]*\/api/);
    expect(csp).toContain("frame-ancestors https://paircode-web.onrender.com");
    expect(csp).toContain("worker-src blob:");
    expect(csp).toContain("form-action 'none'");
  });

  it("builds the public origin from AUTH_URL, then forwarded headers", () => {
    const req = (headers: Record<string, string>) =>
      new Request("http://0.0.0.0:10000/runner/sandbox", { headers });
    expect(publicOrigin(req({}), "https://paircode-web.onrender.com/")).toBe(
      "https://paircode-web.onrender.com",
    );
    expect(
      publicOrigin(
        req({ "x-forwarded-host": "a.example", "x-forwarded-proto": "https" }),
        undefined,
      ),
    ).toBe("https://a.example");
    expect(publicOrigin(req({ host: "localhost:3000" }), undefined)).toBe("http://localhost:3000");
  });
});
