import { describe, expect, it } from "vitest";
import { parseInviteCode } from "../lib/invite-code";

const CODE = "abcDEF0123456789_-abcdefghijklmn"; // 32 base64url characters

describe("parseInviteCode", () => {
  it("accepts a bare code or a full link (with or without a trailing slash or query)", () => {
    expect(parseInviteCode(CODE)).toBe(CODE);
    expect(parseInviteCode(`  ${CODE}\n`)).toBe(CODE);
    expect(parseInviteCode(`https://paircode-web.onrender.com/invite/${CODE}`)).toBe(CODE);
    expect(parseInviteCode(`http://localhost:3000/invite/${CODE}/`)).toBe(CODE);
    expect(parseInviteCode(`https://x.example/invite/${CODE}?utm=1`)).toBe(CODE);
  });

  it("rejects anything that isn't a 32-character code", () => {
    for (const bad of [
      "",
      "abc",
      `${CODE}x`,
      `${CODE.slice(1)}!`,
      "../../api/projects",
      `https://x/p/${CODE}`,
    ]) {
      expect(parseInviteCode(bad), bad).toBeNull();
    }
  });
});
