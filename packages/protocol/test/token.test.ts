import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { signSyncToken, verifySyncToken, type SyncTokenClaims } from "../src/index.js";

const SECRET = "x".repeat(32);
const claims: SyncTokenClaims = {
  sub: "u1",
  pid: "p1",
  user: { id: "u1", name: "Ana", avatarUrl: "", color: "#e11d48" },
};

describe("sync tokens", () => {
  it("round-trips claims", async () => {
    const token = await signSyncToken(claims, SECRET);
    expect(await verifySyncToken(token, SECRET)).toEqual({ ok: true, claims });
  });

  it("rejects a token signed with another secret", async () => {
    const token = await signSyncToken(claims, "y".repeat(32));
    expect(await verifySyncToken(token, SECRET)).toEqual({ ok: false, reason: "invalid" });
  });

  it("reports expiry separately", async () => {
    const token = await signSyncToken(claims, SECRET, -10);
    expect(await verifySyncToken(token, SECRET)).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects the wrong audience and the 'none' algorithm", async () => {
    const wrongAud = await new SignJWT({ pid: "p1", user: claims.user })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("u1")
      .setIssuer("paircode-web")
      .setAudience("something-else")
      .setExpirationTime("1m")
      .sign(new TextEncoder().encode(SECRET));
    expect((await verifySyncToken(wrongAud, SECRET)).ok).toBe(false);

    const header = Buffer.from('{"alg":"none"}').toString("base64url");
    const body = Buffer.from(
      JSON.stringify({
        sub: "u1",
        pid: "p1",
        user: claims.user,
        aud: "paircode-sync",
        iss: "paircode-web",
        exp: 9e9,
      }),
    ).toString("base64url");
    expect((await verifySyncToken(`${header}.${body}.`, SECRET)).ok).toBe(false);
  });

  it("rejects a token whose user id doesn't match its subject", async () => {
    const token = await signSyncToken({ ...claims, user: { ...claims.user, id: "u2" } }, SECRET);
    expect((await verifySyncToken(token, SECRET)).ok).toBe(false);
  });

  it("refuses short secrets", async () => {
    await expect(signSyncToken(claims, "short")).rejects.toThrow();
  });
});
