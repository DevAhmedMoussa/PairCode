import { describe, expect, it } from "vitest";
import { LIMITS, type FileEntry } from "@paircode/protocol";
import { cleanRelativePath, describeUpload, planUpload } from "../lib/upload-plan";
import { readTextFile } from "../lib/text-files";

const text = (s: string) => new TextEncoder().encode(s);
const entry = (path: string, isDir = false): FileEntry => ({
  path,
  isDir,
  createdBy: "u",
  createdAt: 0,
});

describe("planUpload", () => {
  it("keeps relative folders, creates missing parents first, normalises line endings", () => {
    const plan = planUpload([], "", [
      { path: "game/src/main.py", bytes: text("print(1)\r\nprint(2)\r\n") },
      { path: "game/README.md", bytes: text("# hi") },
    ]);
    expect(plan.files).toEqual([
      { path: "game/README.md", text: "# hi" },
      { path: "game/src/main.py", text: "print(1)\nprint(2)\n" },
    ]);
    expect(plan.folders).toEqual(["game", "game/src"]);
    expect(plan.skipped).toEqual([]);
  });

  it("renames a clashing top-level name instead of overwriting or merging", () => {
    const entries: Array<[string, FileEntry]> = [
      ["a", entry("app.py")],
      ["b", entry("src", true)],
      ["c", entry("src/x.ts")],
    ];
    const plan = planUpload(entries, "", [
      { path: "app.py", bytes: text("new") },
      { path: "src/x.ts", bytes: text("x") },
      { path: "src/y.ts", bytes: text("y") },
    ]);
    expect(plan.files.map((f) => f.path)).toEqual(["app-2.py", "src-2/x.ts", "src-2/y.ts"]);
    expect(plan.folders).toEqual(["src-2"]);
  });

  it("lands inside the target folder, which may already exist", () => {
    const plan = planUpload([["d", entry("lib", true)]], "lib", [
      { path: "util/math.ts", bytes: text("export {}") },
    ]);
    expect(plan.files.map((f) => f.path)).toEqual(["lib/util/math.ts"]);
    expect(plan.folders).toEqual(["lib/util"]);
  });

  it("skips binary, non-UTF-8, dependency folders and files past the project limit", () => {
    const plan = planUpload([], "", [
      { path: "logo.png", bytes: new Uint8Array([137, 80, 78, 71, 0, 1]) },
      { path: "latin1.txt", bytes: new Uint8Array([0xe9, 0x41]) },
      { path: "web/node_modules/x/index.js", bytes: text("x") },
      { path: "ok.ts", bytes: text("ok") },
    ]);
    expect(plan.files.map((f) => f.path)).toEqual(["ok.ts"]);
    expect(Object.fromEntries(plan.skipped.map((s) => [s.path, s.reason]))).toEqual({
      "logo.png": "binary",
      "latin1.txt": "not UTF-8 text",
      "web/node_modules/x/index.js": "dependency or build folder",
    });

    const full = Array.from(
      { length: LIMITS.maxFilesPerProject - 1 },
      (_, i): [string, FileEntry] => [`f${i}`, entry(`f${i}.ts`)],
    );
    const limited = planUpload(full, "", [
      { path: "one.ts", bytes: text("1") },
      { path: "two.ts", bytes: text("2") },
    ]);
    expect(limited.files.map((f) => f.path)).toEqual(["one.ts"]);
    expect(limited.skipped[0]?.reason).toMatch(/entry project limit/);
  });

  it("refuses a target inside a file, and paths the tree would reject", () => {
    const intoFile = planUpload([["a", entry("a.ts")]], "a.ts", [
      { path: "b.ts", bytes: text("") },
    ]);
    expect(intoFile.files).toEqual([]);
    const bad = planUpload([], "", [{ path: "x".repeat(600), bytes: text("") }]);
    expect(bad.skipped[0]?.reason).toMatch(/invalid path/);
  });
});

describe("helpers", () => {
  it("cleans browser paths and strips a byte-order mark", () => {
    expect(cleanRelativePath("\\\\a\\\\b//c.ts")).toBe("a/b/c.ts");
    expect(readTextFile(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toEqual({ text: "hi" });
  });

  it("summarises an upload", () => {
    expect(describeUpload(1, [])).toBe("1 file added");
    expect(describeUpload(3, [{ path: "img/a.png", reason: "binary" }])).toBe(
      "3 files added, 1 skipped (a.png: binary)",
    );
  });
});
