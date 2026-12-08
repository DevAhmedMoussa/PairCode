import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { requireUserId, route } from "@/lib/server/http";
import { createFile } from "@/lib/server/projects";

type Ctx = { params: Promise<{ projectId: string }> };

/** Registers a new file's content document; the client then adds the tree entry. */
export const POST = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  return NextResponse.json(await createFile(db(), projectId, userId), { status: 201 });
});
