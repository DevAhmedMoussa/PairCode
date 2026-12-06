import { SignJWT, jwtVerify, errors } from "jose";
import { TIMINGS } from "./limits.js";
import type { AwarenessUser } from "./awareness.js";

/**
 * Short-lived token the web app issues and the sync server verifies (HS256, shared secret).
 * It proves *who* the user is and *which project* they connect to. It deliberately does not
 * carry the role: the sync server reads the current role from Postgres on every join, so a
 * demotion or removal takes effect on the next connection instead of living on in a token.
 */
export type SyncTokenClaims = {
  /** user id */
  sub: string;
  /** project id */
  pid: string;
  user: AwarenessUser;
};

export const SYNC_TOKEN_ISSUER = "paircode-web";
export const SYNC_TOKEN_AUDIENCE = "paircode-sync";
const MIN_SECRET_LENGTH = 32;

function key(secret: string): Uint8Array {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`Sync token secret must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  return new TextEncoder().encode(secret);
}

export async function signSyncToken(
  claims: SyncTokenClaims,
  secret: string,
  ttlSeconds: number = TIMINGS.wsJwtTtlSeconds,
): Promise<string> {
  return new SignJWT({ pid: claims.pid, user: claims.user })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.sub)
    .setIssuer(SYNC_TOKEN_ISSUER)
    .setAudience(SYNC_TOKEN_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key(secret));
}

export type VerifyResult =
  { ok: true; claims: SyncTokenClaims } | { ok: false; reason: "expired" | "invalid" };

function isUser(value: unknown): value is AwarenessUser {
  if (typeof value !== "object" || value === null) return false;
  const u = value as Record<string, unknown>;
  return (
    typeof u.id === "string" &&
    typeof u.name === "string" &&
    typeof u.avatarUrl === "string" &&
    typeof u.color === "string"
  );
}

export async function verifySyncToken(token: string, secret: string): Promise<VerifyResult> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: ["HS256"],
      issuer: SYNC_TOKEN_ISSUER,
      audience: SYNC_TOKEN_AUDIENCE,
    });
    const { sub, pid, user } = payload;
    if (typeof sub !== "string" || typeof pid !== "string" || !isUser(user) || user.id !== sub) {
      return { ok: false, reason: "invalid" };
    }
    return { ok: true, claims: { sub, pid, user } };
  } catch (err) {
    return { ok: false, reason: err instanceof errors.JWTExpired ? "expired" : "invalid" };
  }
}
