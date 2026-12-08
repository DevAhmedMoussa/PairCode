import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { anchorLine, lineAtIndex, lineStartIndex, resolveAnchorLine } from "../src/anchors.js";

function pair(initial: string): { a: Y.Text; b: Y.Text } {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  docA.on("update", (u: Uint8Array) => Y.applyUpdate(docB, u));
  docB.on("update", (u: Uint8Array) => Y.applyUpdate(docA, u));
  docA.getText("content").insert(0, initial);
  return { a: docA.getText("content"), b: docB.getText("content") };
}

const lines = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";

describe("line helpers", () => {
  it("maps lines to indexes and back", () => {
    const content = "one\ntwo\n\nfour";
    expect(lineStartIndex(content, 1)).toBe(0);
    expect(lineStartIndex(content, 2)).toBe(4);
    expect(lineStartIndex(content, 4)).toBe(9);
    expect(lineStartIndex(content, 99)).toBe(9); // clamped to the last line
    expect(lineAtIndex(content, 0)).toBe(1);
    expect(lineAtIndex(content, 5)).toBe(2);
    expect(lineAtIndex(content, 9)).toBe(4);
  });
});

describe("comment anchors", () => {
  it("stay on their line after a teammate inserts 50 lines above (spec acceptance)", () => {
    const { a, b } = pair("function greet() {\n  return 'hi';\n}\n");
    const anchor = anchorLine(a, 2); // Ana comments on "  return 'hi';"
    expect(resolveAnchorLine(b, anchor)).toBe(2);

    // Omar inserts 50 lines at the top, one by one, as typing would.
    for (let i = 50; i >= 1; i--) b.insert(0, `// line ${i}\n`);

    expect(resolveAnchorLine(a, anchor)).toBe(52);
    expect(resolveAnchorLine(b, anchor)).toBe(52);
    const line52 = a.toString().split("\n")[51];
    expect(line52).toBe("  return 'hi';");
  });

  it("follow their line through inserts in the middle and edits on the line itself", () => {
    const { a, b } = pair(lines(10, "row"));
    const anchor = anchorLine(a, 7);
    b.insert(lineStartIndex(b.toString(), 3), lines(5, "new"));
    // Typing at the start of the commented line keeps the comment on it.
    b.insert(lineStartIndex(b.toString(), 12), ">> ");
    expect(resolveAnchorLine(a, anchor)).toBe(12);
    expect(a.toString().split("\n")[11]).toBe(">> row 7");
  });

  it("move up when lines above are deleted, and survive deletion of their own line", () => {
    const { a } = pair(lines(10, "row"));
    const anchor = anchorLine(a, 8);
    a.delete(0, lineStartIndex(a.toString(), 4)); // delete rows 1-3
    expect(resolveAnchorLine(a, anchor)).toBe(5);
    const start = lineStartIndex(a.toString(), 5);
    a.delete(start, "row 8\n".length); // delete the commented line itself
    expect(resolveAnchorLine(a, anchor)).toBe(5); // now on the next line ("row 9")
  });

  it("returns null for garbage or another document's anchor", () => {
    const { a } = pair("x\n");
    expect(resolveAnchorLine(a, new Uint8Array([1, 2, 3]))).toBeNull();
    const other = new Y.Doc().getText("content");
    other.insert(0, "y\n");
    expect(resolveAnchorLine(a, anchorLine(other, 1))).toBeNull();
  });
});
