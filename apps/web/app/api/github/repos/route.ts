import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { listRepos } from "@/lib/server/github";
import { requireUserId, route } from "@/lib/server/http";

/** Repositories the user can push to, most recently pushed first. */
export const GET = route(async () => {
  return NextResponse.json({ repos: await listRepos(db(), await requireUserId()) });
});
