import { NextResponse } from "next/server";
import { z } from "zod";
import { LIMITS_PHASE5, listVersions, nameVersion } from "@/lib/server/collab";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string; fileId: string }> };

const NameVersion = z.object({
  label: z.string().trim().min(1, "Give the version a name").max(LIMITS_PHASE5.labelLength),
});

export const GET = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, fileId } = await params;
  return NextResponse.json({ versions: await listVersions(db(), projectId, fileId, userId) });
});

/** Names the file's current saved state. */
export const POST = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, fileId } = await params;
  const { label } = await readJson(req, NameVersion);
  return NextResponse.json(
    { version: await nameVersion(db(), projectId, fileId, userId, label) },
    { status: 201 },
  );
});
