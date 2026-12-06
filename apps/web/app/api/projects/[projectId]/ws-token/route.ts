import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { requireUserId, route, syncSecret } from "@/lib/server/http";
import { issueSyncToken } from "@/lib/server/projects";

type Ctx = { params: Promise<{ projectId: string }> };

export const GET = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const result = await issueSyncToken(db(), projectId, userId, syncSecret());
  return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
});
