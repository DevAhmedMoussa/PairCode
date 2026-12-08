import { describe, expect, it } from "vitest";
import type { FileEntry } from "@paircode/protocol";
import {
  buildTree,
  freePath,
  newPathError,
  planDelete,
  planMove,
  readEntries,
  type TreeNode,
} from "../src/tree.js";

const f = (path: string): FileEntry => ({ path, isDir: false, createdBy: "u", createdAt: 0 });
const d = (path: string): FileEntry => ({ path, isDir: true, createdBy: "u", createdAt: 0 });

/** Compact view of a tree for assertions: "name/" for folders. */
function shape(nodes: TreeNode[]): unknown[] {
  return nodes.map((n) => (n.isDir ? { [`${n.name}/`]: shape(n.children) } : n.name));
}

describe("buildTree", () => {
  it("nests, sorts folders first, and orders names naturally", () => {
    const tree = buildTree([
      ["1", f("b.ts")],
      ["2", d("src")],
      ["3", f("src/file10.ts")],
      ["4", f("src/file2.ts")],
      ["5", f("a.ts")],
    ]);
    expect(shape(tree)).toEqual([{ "src/": ["file2.ts", "file10.ts"] }, "a.ts", "b.ts"]);
  });

  it("shows files whose folder entry is missing under an implied folder", () => {
    const tree = buildTree([["1", f("lib/util/x.ts")]]);
    expect(shape(tree)).toEqual([{ "lib/": [{ "util/": ["x.ts"] }] }]);
    expect(tree[0]?.id).toBeNull();
  });

  it("marks two entries with the same path (concurrent creates) as duplicates", () => {
    const tree = buildTree([
      ["1", f("a.ts")],
      ["2", f("a.ts")],
    ]);
    expect(tree.map((n) => [n.id, n.duplicate])).toEqual([
      ["1", true],
      ["2", true],
    ]);
  });

  it("ignores malformed map values", () => {
    expect(
      readEntries([
        ["1", f("ok.ts")],
        ["2", { path: "../x" }],
        ["3", 42],
      ]),
    ).toHaveLength(1);
  });
});

describe("planMove / planDelete", () => {
  const entries: Array<[string, FileEntry]> = [
    ["dir", d("src")],
    ["a", f("src/a.ts")],
    ["deep", f("src/lib/b.ts")],
    ["other", f("srcx.ts")],
    ["top", f("main.ts")],
  ];

  it("renames a file", () => {
    expect(planMove(entries, "top", "index.ts")).toEqual([["top", f("index.ts")]]);
  });

  it("moves a folder with everything inside it (and nothing that merely shares a prefix)", () => {
    const plan = planMove(entries, "dir", "app/src");
    expect(plan).toEqual([
      ["dir", d("app/src")],
      ["a", f("app/src/a.ts")],
      ["deep", f("app/src/lib/b.ts")],
    ]);
  });

  it("refuses collisions, moves into itself, and invalid paths", () => {
    expect(planMove(entries, "top", "srcx.ts")).toEqual({ error: '"srcx.ts" already exists' });
    expect(planMove(entries, "dir", "src/inner")).toHaveProperty("error");
    expect(planMove(entries, "top", "../main.ts")).toHaveProperty("error");
    expect(planMove(entries, "top", "srcx.ts/child.ts")).toHaveProperty("error");
    expect(planMove(entries, "missing", "x.ts")).toHaveProperty("error");
  });

  it("deletes a folder with its contents", () => {
    expect(planDelete(entries, "dir").sort()).toEqual(["a", "deep", "dir"]);
    expect(planDelete(entries, "other")).toEqual(["other"]);
  });
});

describe("naming", () => {
  const entries: Array<[string, FileEntry]> = [
    ["1", f("untitled.ts")],
    ["2", f("untitled-2.ts")],
    ["3", d("src")],
  ];
  it("finds a free name", () => {
    expect(freePath(entries, "", "untitled.ts")).toBe("untitled-3.ts");
    expect(freePath(entries, "src", "untitled.ts")).toBe("src/untitled.ts");
  });
  it("explains why a path can't be used", () => {
    expect(newPathError(entries, "untitled.ts")).toMatch(/already exists/);
    expect(newPathError(entries, "untitled.ts/x")).toMatch(/is a file/);
    expect(newPathError(entries, "src/new.ts")).toBeNull();
    expect(newPathError(entries, "untitled.ts", "1")).toBeNull(); // renaming to itself
  });
});
