import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  isTyping,
  peopleInRoom,
  pickFollowee,
  readAllPresence,
  readPresence,
  TYPING_MAX_MS,
} from "../src/presence.js";

const user = (id: string, name = id) => ({ id, name, avatarUrl: "", color: "#2563eb" });

describe("readPresence", () => {
  it("reads valid fields and drops malformed ones", () => {
    const p = readPresence(7, {
      user: user("u1"),
      activeFileId: "f1",
      viewport: { firstLine: 10, lastLine: 40 },
      following: "u2",
      typingUntil: 123,
    });
    expect(p).toMatchObject({ clientId: 7, activeFileId: "f1", following: "u2", typingUntil: 123 });

    const bad = readPresence(8, {
      user: user("u1"),
      activeFileId: 5,
      viewport: { firstLine: 40, lastLine: 10 },
      following: "x".repeat(500),
    });
    expect(bad).toMatchObject({ activeFileId: null, viewport: null, following: null });
    expect(readPresence(9, { activeFileId: "f1" })).toBeNull(); // no user
  });
});

describe("following and the presence bar", () => {
  const states = new Map<number, unknown>([
    [1, { user: user("ana", "Ana"), activeFileId: "old" }],
    [2, { user: user("ana", "Ana"), activeFileId: "new" }],
    [3, { user: user("me", "Me") }],
    [4, { user: user("bob", "Bob") }],
  ]);
  const meta = new Map([
    [1, { lastUpdated: 100 }],
    [2, { lastUpdated: 200 }],
    [3, { lastUpdated: 50 }],
    [4, { lastUpdated: 10 }],
  ]);

  it("follows the client the person used most recently", () => {
    expect(pickFollowee(readAllPresence(states, meta), "ana")?.activeFileId).toBe("new");
    expect(pickFollowee(readAllPresence(states, meta), "nobody")).toBeNull();
  });

  it("lists each person once, self first", () => {
    const people = peopleInRoom(readAllPresence(states, meta), "me");
    expect(people.map((p) => p.user.id)).toEqual(["me", "ana", "bob"]);
  });

  it("shows typing only for a short, plausible window", () => {
    const p = readPresence(1, { user: user("a"), typingUntil: 2_000 })!;
    expect(isTyping(p, 1_000)).toBe(true);
    expect(isTyping(p, 2_500)).toBe(false);
    const far = readPresence(1, { user: user("a"), typingUntil: 1_000 + TYPING_MAX_MS + 1 })!;
    expect(isTyping(far, 1_000)).toBe(false);
  });
});

describe("per-user undo (the Y.UndoManager configuration EditorSession uses)", () => {
  it("undo reverts only my edits, never a teammate's, and redo restores them", () => {
    const mine = new Y.Doc();
    const theirs = new Y.Doc();
    mine.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== "remote") Y.applyUpdate(theirs, u, "remote");
    });
    theirs.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== "remote") Y.applyUpdate(mine, u, "remote");
    });
    const text = mine.getText("content");
    const myBinding = {}; // stands in for y-monaco's MonacoBinding (the local origin)
    const undo = new Y.UndoManager(text, {
      trackedOrigins: new Set([myBinding]),
      captureTimeout: 0,
    });

    mine.transact(() => text.insert(0, "mine "), myBinding);
    theirs.getText("content").insert(5, "theirs ");
    mine.transact(() => text.insert(text.length, "again"), myBinding);
    expect(text.toString()).toBe("mine theirs again");

    undo.undo();
    expect(text.toString()).toBe("mine theirs ");
    undo.undo();
    expect(text.toString()).toBe("theirs ");
    undo.undo(); // nothing of mine left: the teammate's text stays
    expect(text.toString()).toBe("theirs ");
    expect(theirs.getText("content").toString()).toBe("theirs ");

    undo.redo();
    undo.redo();
    expect(text.toString()).toBe("mine theirs again");
  });
});
