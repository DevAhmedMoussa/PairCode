import { describe, expect, it } from "vitest";
import { Role } from "../src/index.js";

describe("generated client", () => {
  it("exposes the Role enum from the schema", () => {
    expect(Object.values(Role).sort()).toEqual(["EDITOR", "OWNER", "VIEWER"]);
  });
});
