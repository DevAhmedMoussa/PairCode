import { describe, expect, it } from "vitest";
import { canEdit, fileRoom, parseRoom, projectRoom } from "../src/index.js";

describe("room naming", () => {
  it("builds project and file room names", () => {
    expect(projectRoom("abc123")).toBe("project:abc123");
    expect(fileRoom("f_1-x")).toBe("file:f_1-x");
  });

  it("round-trips through parseRoom", () => {
    expect(parseRoom(projectRoom("p1"))).toEqual({ kind: "project", id: "p1" });
    expect(parseRoom(fileRoom("f1"))).toEqual({ kind: "file", id: "f1" });
  });

  it("rejects malformed names without throwing", () => {
    for (const bad of [
      "",
      "project",
      "project:",
      "user:1",
      "file:../x",
      "file:a b",
      `file:${"a".repeat(65)}`,
    ]) {
      expect(parseRoom(bad)).toBeNull();
    }
  });

  it("throws when building a room from an invalid id", () => {
    expect(() => projectRoom("../etc")).toThrow();
    expect(() => fileRoom("")).toThrow();
  });
});

describe("roles", () => {
  it("only owners and editors can edit", () => {
    expect(canEdit("OWNER")).toBe(true);
    expect(canEdit("EDITOR")).toBe(true);
    expect(canEdit("VIEWER")).toBe(false);
  });
});
