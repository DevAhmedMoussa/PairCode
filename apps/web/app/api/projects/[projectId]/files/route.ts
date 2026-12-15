import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";
import { MAX_FILES_PER_REQUEST, createFile, createFiles } from "@/lib/server/projects";

type Ctx = { params: Promise<{ projectId: string }> };

const Batch = z.object({ count: z.number().int().min(1).max(MAX_FILES_PER_REQUEST) });

/**
 * Registers new files' content documents; the client then adds the tree entries.
 * No body: one file, `{ fileId }`. `{ count }`: a batch (uploads), `{ fileIds }`.
 */
export const POST = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  if (req.headers.get("content-type")?.includes("application/json")) {
    const { count } = await readJson(req, Batch);
    return NextResponse.json(await createFiles(db(), projectId, userId, count), { status: 201 });
  }
  return NextResponse.json(await createFile(db(), projectId, userId), { status: 201 });
});
