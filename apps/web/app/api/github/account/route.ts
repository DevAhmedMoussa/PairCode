import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { disconnectGithub } from "@/lib/server/github";
import { requireUserId, route } from "@/lib/server/http";

/** Forgets this user's GitHub token (they can also revoke it on GitHub). */
export const DELETE = route(async () => {
  await disconnectGithub(db(), await requireUserId());
  return NextResponse.json({ ok: true });
});
