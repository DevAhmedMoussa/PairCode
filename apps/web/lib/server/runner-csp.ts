/**
 * The code runner's sandbox page (ADR 0008). It is loaded in an iframe with
 * sandbox="allow-scripts", so it has an opaque origin; this policy is the second wall:
 * scripts and network only from the pinned Pyodide CDN path and our own /runner/ assets
 * (so user code can't call /api/* or any other host), workers only from blob: URLs, and
 * only our own pages may embed it.
 */
export const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

export function runnerCsp(appOrigin: string): string {
  const assets = `${appOrigin}/runner/`;
  return [
    "default-src 'none'",
    // 'unsafe-eval' and 'wasm-unsafe-eval': running JavaScript and Pyodide's WebAssembly
    // *is* the point of this page; the opaque origin is what makes that harmless.
    `script-src ${assets} ${PYODIDE_BASE} 'unsafe-eval' 'wasm-unsafe-eval'`,
    "worker-src blob:",
    `connect-src ${assets} ${PYODIDE_BASE}`,
    `frame-ancestors ${appOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** The site's public origin for this request (behind Render's proxy, req.url says 0.0.0.0). */
export function publicOrigin(req: Request, configured = process.env.AUTH_URL): string {
  if (configured) return new URL(configured).origin;
  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host");
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    new URL(req.url).protocol.replace(":", "");
  return host ? `${proto}://${host}` : new URL(req.url).origin;
}
