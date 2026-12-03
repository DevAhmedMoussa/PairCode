import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  collectRemoteCursors,
  cssString,
  cursorCss,
  readRemoteUser,
  resolveWireCursor,
  safeColor,
  toWireCursor,
} from "../src/cursors.js";
import { CURSOR_COLORS, randomIdentity } from "../src/identity.js";

function pair() {
  const a = new Y.Doc();
  const b = new Y.Doc();
  a.on("update", (u: Uint8Array) => Y.applyUpdate(b, u));
  b.on("update", (u: Uint8Array) => Y.applyUpdate(a, u));
  return { a, b, ta: a.getText("content"), tb: b.getText("content") };
}

describe("relative cursor positions", () => {
  it("stay on the same character when someone types before them", () => {
    const { a, b, ta, tb } = pair();
    ta.insert(0, "hello world");
    // B's caret sits before "world" (offset 6)
    const wire = JSON.parse(JSON.stringify(toWireCursor(tb, 6, 6)));
    ta.insert(0, ">>> "); // A types above/before it
    expect(resolveWireCursor(a, ta, wire)).toEqual({ anchor: 10, head: 10 });
    expect(ta.toString().slice(10)).toBe("world");
    b.destroy();
  });

  it("round-trip through JSON (how awareness sends them)", () => {
    const { a, ta } = pair();
    ta.insert(0, "abcdef");
    const wire = JSON.parse(JSON.stringify(toWireCursor(ta, 4, 1)));
    expect(resolveWireCursor(a, ta, wire)).toEqual({ anchor: 4, head: 1 });
  });

  it("reject positions that belong to another text", () => {
    const { a, ta } = pair();
    ta.insert(0, "abc");
    const other = a.getText("other");
    other.insert(0, "xyz");
    expect(resolveWireCursor(a, ta, toWireCursor(other, 1, 1))).toBeNull();
  });
});

describe("collectRemoteCursors", () => {
  it("skips the local client, other files and malformed states", () => {
    const { a, ta } = pair();
    ta.insert(0, "some text");
    const user = { id: "u", name: "Ana", avatarUrl: "", color: "#e11d48" };
    const states = new Map<number, unknown>([
      [1, { user, activeFileId: "f", cursor: toWireCursor(ta, 2, 5) }],
      [a.clientID, { user, activeFileId: "f", cursor: toWireCursor(ta, 0, 0) }], // local
      [3, { user, activeFileId: "other", cursor: toWireCursor(ta, 1, 1) }], // other file
      [4, { user: { name: 5 }, activeFileId: "f", cursor: toWireCursor(ta, 1, 1) }], // bad user
      [5, { user, activeFileId: "f", cursor: "nope" }], // bad cursor
      [6, null],
    ]);
    expect(collectRemoteCursors(states, a.clientID, a, ta, "f")).toEqual([
      { clientId: 1, user, anchor: 2, head: 5 },
    ]);
  });
});

describe("untrusted names and colours in CSS", () => {
  it("escapes everything that could break out of the CSS string", () => {
    const evil = `"; } body { display: none } .x::after { content: "`;
    const encoded = cssString(evil);
    expect(encoded.slice(1, -1)).not.toMatch(/["{};]/);
    expect(cssString("Ana B.")).toBe('"Ana B."');
  });

  it("only allows hex colours", () => {
    expect(safeColor("#abc123")).toBe("#abc123");
    expect(safeColor("red; background: url(x)")).toBe("#64748b");
  });

  it("builds per-client rules", () => {
    const css = cursorCss([
      {
        clientId: 7,
        user: { id: "u", name: "Ana", avatarUrl: "", color: "#2563eb" },
        anchor: 0,
        head: 0,
      },
    ]);
    expect(css).toContain(".pc-caret-7 { border-left-color: #2563eb; }");
    expect(css).toContain('content: "Ana"');
  });

  it("readRemoteUser accepts valid users only", () => {
    expect(readRemoteUser({ user: { id: "1", name: "A", color: "#fff" } })).toEqual({
      id: "1",
      name: "A",
      color: "#fff",
      avatarUrl: "",
    });
    expect(readRemoteUser({ user: "x" })).toBeNull();
  });
});

describe("randomIdentity", () => {
  it("picks a palette colour and a two-word name", () => {
    const user = randomIdentity(() => 0.5);
    expect(CURSOR_COLORS).toContain(user.color);
    expect(user.name.split(" ")).toHaveLength(2);
  });
});
