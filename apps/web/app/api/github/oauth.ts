import "server-only";

export const STATE_COOKIE = "pc_github_state";

/** Only our own project pages (or the dashboard) are valid places to come back to. */
export function safeReturnTo(value: string | null | undefined): string {
  return value && /^\/p\/[A-Za-z0-9_-]{1,64}$/.test(value) ? value : "/dashboard";
}

/** Must sit under the OAuth app's callback URL (set it to the site root; ADR 0009). */
export function callbackUrl(req: Request): string {
  const origin = (process.env.APP_ORIGIN ?? new URL(req.url).origin).replace(/\/+$/, "");
  return `${origin}/api/github/callback`;
}
