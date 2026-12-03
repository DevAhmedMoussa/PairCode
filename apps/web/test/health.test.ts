import { describe, expect, it } from "vitest";
import { GET } from "../app/api/health/route";
import { cn } from "../lib/utils";

describe("web", () => {
  it("health route reports ok", async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: "web" });
  });

  it("cn merges conflicting Tailwind classes", () => {
    const hidden = false;
    expect(cn("p-2", hidden && "hidden", "p-4")).toBe("p-4");
  });
});
