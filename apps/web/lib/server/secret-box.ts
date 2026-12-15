import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Seals secrets we must store (GitHub tokens, ADR 0009) with AES-256-GCM. The key is
 * derived from AUTH_SECRET with HKDF, so a database dump alone doesn't reveal tokens, and
 * rotating AUTH_SECRET simply makes everyone reconnect GitHub.
 *
 * Format: "v1.<iv>.<tag>.<ciphertext>", base64url parts.
 */

function key(secret: string, purpose: string): Buffer {
  if (secret.length < 32) throw new Error("AUTH_SECRET must be set and at least 32 characters");
  return Buffer.from(hkdfSync("sha256", secret, "paircode", purpose, 32));
}

export function seal(
  plaintext: string,
  purpose: string,
  secret: string = process.env.AUTH_SECRET ?? "",
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret, purpose), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), data]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
}

/** The plaintext, or null if the box was tampered with or sealed with another secret. */
export function open(
  sealed: string,
  purpose: string,
  secret: string = process.env.AUTH_SECRET ?? "",
): string | null {
  const [version, iv, tag, data] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || data === undefined) return null;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(secret, purpose),
      Buffer.from(iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
