import "server-only";
import { timingSafeEqual } from "node:crypto";

export const STATE_COOKIE = "pc_github_state";

/**
 * Where GitHub sends the browser back after "Connect GitHub": exactly the sign-in callback
 * the OAuth app already registers, so connecting needs no change to the app's settings
 * (GitHub refuses other paths when an app registers several callback URLs). The Auth.js
 * route hands a request to the Connect handler only when its `state` matches the Connect
 * cookie (isConnectCallback); every other request there is a normal sign-in.
 */
export const CALLBACK_PATH = "/api/auth/callback/github";

/** Only our own project pages (or the dashboard) are valid places to come back to. */
export function safeReturnTo(value: string | null | undefined): string {
  return value && /^\/p\/[A-Za-z0-9_-]{1,64}$/.test(value) ? value : "/dashboard";
}

/**
 * The site's public address, as the browser sees it. Behind Render's proxy `req.url` is the
 * container's own address (http://0.0.0.0:10000), so configured URLs come first, then the
 * proxy's forwarded headers, and the raw request only as a last resort (local dev).
 */
export function publicOrigin(
  req: Request,
  env: { APP_ORIGIN?: string; AUTH_URL?: string } = {
    APP_ORIGIN: process.env.APP_ORIGIN,
    AUTH_URL: process.env.AUTH_URL,
  },
): string {
  for (const configured of [env.APP_ORIGIN, env.AUTH_URL]) {
    if (!configured) continue;
    try {
      return new URL(configured).origin;
    } catch {
      // not a URL: try the next source
    }
  }
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (host) {
    const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
    return `${proto}://${host}`;
  }
  return new URL(req.url).origin;
}

/** Must sit under the OAuth app's callback URL (see CALLBACK_PATH). */
export function callbackUrl(
  req: Request,
  env?: { APP_ORIGIN?: string; AUTH_URL?: string },
): string {
  return `${publicOrigin(req, env)}${CALLBACK_PATH}`;
}

/** The Connect cookie: "<state>.<returnTo>". */
export function readStateCookie(value: string | undefined): { state: string; returnTo: string } {
  const [state = "", returnTo = ""] = (value ?? "").split(/\.(.*)/s);
  return { state, returnTo };
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** True when GitHub is returning from "Connect GitHub" (not from sign-in). */
export function isConnectCallback(url: URL, cookie: string | undefined): boolean {
  const { state } = readStateCookie(cookie);
  const given = url.searchParams.get("state") ?? "";
  return url.pathname === CALLBACK_PATH && state !== "" && same(state, given);
}
