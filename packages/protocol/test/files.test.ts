import { describe, expect, it } from "vitest";
import {
  baseName,
  isWithin,
  parentPath,
  parseClientBroadcast,
  parseFileEntry,
  parseServerBroadcast,
  pathError,
} from "../src/index.js";

describe("pathError (spec: no '..', no absolute paths, max length)", () => {
  it("accepts ordinary relative paths", () => {
    for (const p of ["main.ts", "src/index.ts", "a/b/c.d.ts", ".env.example", "My File.md"]) {
      expect(pathError(p), p).toBeNull();
    }
  });

  it("rejects traversal, absolute, empty and odd paths", () => {
    for (const p of [
      "",
      "/etc/passwd",
      "../x",
      "a/../b",
      "a/./b",
      "a//b",
      "a/",
      "C:\\x",
      "a\\b",
      "x\u0000y",
      " lead",
      "trail ",
      "a".repeat(600),
      `${"b".repeat(256)}/c`,
    ]) {
      expect(pathError(p), JSON.stringify(p)).not.toBeNull();
    }
  });
});

describe("parseFileEntry", () => {
  const ok = { path: "src/a.ts", isDir: false, createdBy: "u1", createdAt: 1 };
  it("accepts a well-formed entry", () => {
    expect(parseFileEntry(ok)).toEqual(ok);
  });
  it("rejects bad shapes, bad paths and extra fields", () => {
    expect(parseFileEntry(null)).toBeNull();
    expect(parseFileEntry("x")).toBeNull();
    expect(parseFileEntry({ ...ok, path: "../a" })).toBeNull();
    expect(parseFileEntry({ ...ok, isDir: "no" })).toBeNull();
    expect(parseFileEntry({ ...ok, createdAt: Number.NaN })).toBeNull();
    expect(parseFileEntry({ ...ok, extra: 1 })).toBeNull();
  });
});

describe("path helpers", () => {
  it("splits and compares paths", () => {
    expect(parentPath("a/b/c.ts")).toBe("a/b");
    expect(parentPath("c.ts")).toBe("");
    expect(baseName("a/b/c.ts")).toBe("c.ts");
    expect(isWithin("a/b/c", "a/b")).toBe(true);
    expect(isWithin("a/b", "a/b")).toBe(true);
    expect(isWithin("a/bc", "a/b")).toBe(false);
  });
});

describe("broadcast messages", () => {
  it("accepts only known client kinds", () => {
    expect(parseClientBroadcast('{"kind":"summon"}')).toEqual({ kind: "summon" });
    expect(parseClientBroadcast('{"kind":"rm -rf"}')).toBeNull();
    expect(parseClientBroadcast("not json")).toBeNull();
    expect(parseClientBroadcast(`{"kind":"summon","pad":"${"x".repeat(2000)}"}`)).toBeNull();
  });
  it("accepts refresh notices for comments (with a valid file id) and chat", () => {
    expect(parseClientBroadcast('{"kind":"refresh","topic":"chat"}')).toEqual({
      kind: "refresh",
      topic: "chat",
    });
    expect(parseClientBroadcast('{"kind":"refresh","topic":"comments","fileId":"f_1"}')).toEqual({
      kind: "refresh",
      topic: "comments",
      fileId: "f_1",
    });
    expect(parseClientBroadcast('{"kind":"refresh","topic":"comments"}')).toBeNull();
    expect(
      parseClientBroadcast('{"kind":"refresh","topic":"comments","fileId":"../x"}'),
    ).toBeNull();
    expect(parseClientBroadcast('{"kind":"refresh","topic":"secrets"}')).toBeNull();
  });
  it("validates what the server relays", () => {
    const msg = { kind: "summon", at: 1, from: { id: "u", name: "Ana", color: "#fff" } };
    expect(parseServerBroadcast(JSON.stringify(msg))?.from.avatarUrl).toBe("");
    expect(parseServerBroadcast('{"kind":"summon"}')).toBeNull();
  });
});
