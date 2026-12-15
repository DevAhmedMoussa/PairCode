import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { pullProject } from "@/lib/server/github";
import { requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string }> };

/** What changed on GitHub; the client applies it live, then confirms. */
export const POST = route(async (_req, { params }: Ctx) => {
  const { projectId } = await params;
  return NextResponse.json(await pullProject(db(), projectId, await requireUserId()));
});

export const maxDuration = 60;
