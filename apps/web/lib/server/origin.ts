/**
 * Mutating requests must come from our own pages. Browsers always send Origin on
 * cross-site POST/PATCH/DELETE; together with SameSite=Lax session cookies this blocks
 * CSRF. (Spec: "CORS and WebSocket Origin checks restricted to the app's domain".)
 *
 * "Our own" = the host the browser addressed (the Host header, or X-Forwarded-Host behind
 * a proxy), or the configured APP_ORIGIN. We don't compare against req.url: Next and
 * proxies rewrite it (in dev it reads localhost even when the browser used 127.0.0.1).
 * A cross-site page can't set Host or X-Forwarded-Host, so this stays CSRF-safe.
 * Returns true when the request may proceed.
 */
export function isSameOrigin(
  req: Request,
  appOrigin: string | undefined = process.env.APP_ORIGIN,
): boolean {
  if (req.method === "GET" || req.method === "HEAD") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  if (appOrigin !== undefined && origin === appOrigin) return true;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false; // "null" or garbage
  }
  const forwarded = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwarded || req.headers.get("host") || new URL(req.url).host;
  return originHost === host;
}
