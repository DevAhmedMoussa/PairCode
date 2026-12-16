import "server-only";

export const STATE_COOKIE = "pc_github_state";

/**
 * Where GitHub sends the browser back after "Connect GitHub". It sits inside the sign-in
 * callback the OAuth app already registers (/api/auth/callback/github): GitHub accepts any
 * path below the registered one, so connecting needs no change to the app's settings.
 * (A static route here wins over Auth.js's [...nextauth] catch-all.)
 */
export const CALLBACK_PATH = "/api/auth/callback/github/connect";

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
