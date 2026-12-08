import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { anchorLine, resolveAnchorLine } from "../src/anchors.js";
import { restoreText } from "../src/restore.js";

const ME = Symbol("my binding");

function connected(): { mine: Y.Text; theirs: Y.Text; flush: () => void } {
  const a = new Y.Doc();
  const b = new Y.Doc();
  const queue: Array<() => void> = [];
  a.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin !== "remote") queue.push(() => Y.applyUpdate(b, u, "remote"));
  });
  b.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin !== "remote") queue.push(() => Y.applyUpdate(a, u, "remote"));
  });
  return {
    mine: a.getText("content"),
    theirs: b.getText("content"),
    flush: () => queue.splice(0).forEach((f) => f()),
  };
}

describe("restoring a version", () => {
  it("turns the live text into the old one, for everyone (spec acceptance, part 1)", () => {
    const { mine, theirs, flush } = connected();
    mine.insert(0, "const a = 1;\nconst b = 2;\n");
    flush();
    const version = mine.toString();
    theirs.insert(theirs.length, "oops();\n");
    mine.delete(0, 6);
    flush();

    const result = restoreText(mine, version, ME);
    flush();
    expect(mine.toString()).toBe(version);
    expect(theirs.toString()).toBe(version);
    expect(result.deleted).toBeGreaterThan(0);
    expect(result.inserted).toBeGreaterThan(0);
  });

  it("is undone by the restorer's own Ctrl+Z, and that syncs too (spec acceptance, part 2)", () => {
    const { mine, theirs, flush } = connected();
    mine.insert(0, "v1 line\n");
    flush();
    const version = mine.toString();
    mine.insert(mine.length, "v2 line\n");
    flush();
    const before = mine.toString();

    const undo = new Y.UndoManager(mine, { trackedOrigins: new Set([ME]) });
    restoreText(mine, version, ME);
    flush();
    expect(theirs.toString()).toBe(version);
    undo.undo();
    flush();
    expect(mine.toString()).toBe(before);
    expect(theirs.toString()).toBe(before);
  });

  it("merges with a teammate typing at the same time", () => {
    const { mine, theirs, flush } = connected();
    mine.insert(0, "alpha\nbeta\ngamma\n");
    flush();
    const version = "alpha\ngamma\n"; // an older version without "beta"
    theirs.insert(0, "// header\n"); // concurrent, not yet delivered
    restoreText(mine, version, ME);
    flush();
    expect(mine.toString()).toBe("// header\nalpha\ngamma\n");
    expect(theirs.toString()).toBe(mine.toString());
  });

  it("keeps unchanged lines' identity, so comments on them stay put", () => {
    const { mine } = connected();
    mine.insert(0, "one\ntwo\nthree\nfour\n");
    const anchor = anchorLine(mine, 4); // "four"
    restoreText(mine, "zero\none\nthree\nfour\n", ME);
    expect(resolveAnchorLine(mine, anchor)).toBe(4);
    expect(mine.toString().split("\n")[3]).toBe("four");
  });

  it("does nothing when the text is already the version", () => {
    const { mine } = connected();
    mine.insert(0, "same");
    expect(restoreText(mine, "same", ME)).toEqual({ deleted: 0, inserted: 0 });
  });
});
