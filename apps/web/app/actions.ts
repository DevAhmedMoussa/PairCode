"use server";

import { signIn, signOut } from "@/auth";
import { devLoginEnabled, findDevUser } from "@/lib/server/dev-login";

export async function signInWithGitHub(formData: FormData): Promise<void> {
  await signIn("github", { redirectTo: safeRedirect(formData.get("redirectTo")) });
}

export async function signInAsDevUser(formData: FormData): Promise<void> {
  if (!devLoginEnabled()) throw new Error("Dev login is disabled");
  const user = findDevUser(formData.get("user"));
  if (!user) throw new Error("Unknown dev user");
  await signIn("dev", { user: user.key, redirectTo: safeRedirect(formData.get("redirectTo")) });
}

export async function signOutAction(): Promise<void> {
  await signOut({ redirectTo: "/" });
}

/** Only same-site paths: never redirect to another origin after sign-in. */
function safeRedirect(value: FormDataEntryValue | null): string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//")
    ? value
    : "/dashboard";
}
