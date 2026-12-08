import { NextResponse } from "next/server";
import { z } from "zod";
import { LIMITS_PHASE5, createComment, listComments } from "@/lib/server/collab";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string; fileId: string }> };

const CreateComment = z.object({
  body: z.string().trim().min(1, "Write something").max(LIMITS_PHASE5.commentLength),
  /** base64 Yjs RelativePosition of the line (new threads). */
  anchor: z.string().max(512).optional(),
  parentId: z.string().max(40).optional(),
});

export const GET = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, fileId } = await params;
  return NextResponse.json({ comments: await listComments(db(), projectId, fileId, userId) });
});

export const POST = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, fileId } = await params;
  const input = await readJson(req, CreateComment);
  return NextResponse.json(
    { comment: await createComment(db(), projectId, fileId, userId, input) },
    { status: 201 },
  );
});
