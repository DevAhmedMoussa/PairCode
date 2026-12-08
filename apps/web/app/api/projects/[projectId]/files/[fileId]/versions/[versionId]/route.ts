import { NextResponse } from "next/server";
import { readVersion } from "@/lib/server/collab";
import { db } from "@/lib/server/db";
import { requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string; fileId: string; versionId: string }> };

export const GET = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, fileId, versionId } = await params;
  return NextResponse.json({
    version: await readVersion(db(), projectId, fileId, versionId, userId),
  });
});
