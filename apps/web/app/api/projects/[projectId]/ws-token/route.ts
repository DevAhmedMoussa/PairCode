import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { requireUserId, route, syncSecret } from "@/lib/server/http";
import { issueSyncToken } from "@/lib/server/projects";

type Ctx = { params: Promise<{ projectId: string }> };

export const GET = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const result = await issueSyncToken(db(), projectId, userId, syncSecret());
  // Where the browser should connect, read at request time (not baked into the bundle at
  // build time), so one image works in any environment. Unset: the client's default.
  const syncUrl = process.env.SYNC_PUBLIC_URL || null;
  return NextResponse.json({ ...result, syncUrl }, { headers: { "cache-control": "no-store" } });
});
