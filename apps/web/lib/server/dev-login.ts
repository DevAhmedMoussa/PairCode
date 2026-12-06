/**
 * Dev-only sign-in as fixed test users, so local two-person testing and automated tests
 * don't need GitHub. Enabled only when AUTH_DEV_LOGIN=true AND the app is not running in
 * production; asking for it in production is a startup error, never a silent fallback.
 */
export const DEV_USERS = [
  { key: "ana", githubId: -1, name: "Ana (dev)", color: "#e11d48" },
  { key: "omar", githubId: -2, name: "Omar (dev)", color: "#2563eb" },
  { key: "vera", githubId: -3, name: "Vera (dev)", color: "#16a34a" },
] as const;

export type DevUserKey = (typeof DEV_USERS)[number]["key"];

export function devLoginEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const requested = env.AUTH_DEV_LOGIN === "true";
  if (requested && env.NODE_ENV === "production") {
    throw new Error("AUTH_DEV_LOGIN=true is not allowed when NODE_ENV=production");
  }
  return requested;
}

export function findDevUser(key: unknown) {
  return DEV_USERS.find((u) => u.key === key) ?? null;
}
