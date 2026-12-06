import { describe, expect, it } from "vitest";
import { devLoginEnabled, findDevUser } from "../lib/server/dev-login";
import { isSameOrigin } from "../lib/server/origin";

describe("dev login guard", () => {
  it("is off unless explicitly enabled", () => {
    expect(devLoginEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(devLoginEnabled({ NODE_ENV: "development", AUTH_DEV_LOGIN: "true" })).toBe(true);
  });

  it("refuses to run in production, loudly", () => {
    expect(() => devLoginEnabled({ NODE_ENV: "production", AUTH_DEV_LOGIN: "true" })).toThrow();
    expect(devLoginEnabled({ NODE_ENV: "production" })).toBe(false);
  });

  it("only knows the fixed dev users", () => {
    expect(findDevUser("ana")?.githubId).toBe(-1);
    expect(findDevUser("admin")).toBeNull();
    expect(findDevUser(undefined)).toBeNull();
  });
});

describe("same-origin check for mutating requests", () => {
  const req = (method: string, origin?: string) =>
    new Request("http://localhost:3000/api/projects", {
      method,
      headers: origin ? { origin } : {},
    });

  it("allows reads and same-origin writes", () => {
    expect(isSameOrigin(req("GET"), undefined)).toBe(true);
    expect(isSameOrigin(req("POST", "http://localhost:3000"), undefined)).toBe(true);
  });

  it("refuses cross-site and origin-less writes", () => {
    expect(isSameOrigin(req("POST", "https://evil.example"), undefined)).toBe(false);
    expect(isSameOrigin(req("DELETE"), undefined)).toBe(false);
  });

  it("accepts the configured public origin (behind a proxy)", () => {
    expect(isSameOrigin(req("PATCH", "https://paircode.dev"), "https://paircode.dev")).toBe(true);
  });

  it("matches the host the browser addressed, not the rewritten request URL", () => {
    // Next dev reports req.url as localhost even when the browser used 127.0.0.1.
    const addressed = (origin: string, headers: Record<string, string>) =>
      new Request("http://localhost:3000/api/invites/x/accept", {
        method: "POST",
        headers: { origin, ...headers },
      });
    expect(
      isSameOrigin(addressed("http://127.0.0.1:3000", { host: "127.0.0.1:3000" }), undefined),
    ).toBe(true);
    expect(
      isSameOrigin(
        addressed("https://paircode.dev", { host: "web:3000", "x-forwarded-host": "paircode.dev" }),
        undefined,
      ),
    ).toBe(true);
    expect(
      isSameOrigin(addressed("https://evil.example", { host: "127.0.0.1:3000" }), undefined),
    ).toBe(false);
    expect(isSameOrigin(addressed("null", { host: "127.0.0.1:3000" }), undefined)).toBe(false);
  });
});
