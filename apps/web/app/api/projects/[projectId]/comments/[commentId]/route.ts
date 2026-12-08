import { NextResponse } from "next/server";
import { z } from "zod";
import { LIMITS_PHASE5, deleteComment, updateComment } from "@/lib/server/collab";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string; commentId: string }> };

const UpdateComment = z
  .object({
    body: z.string().trim().min(1).max(LIMITS_PHASE5.commentLength).optional(),
    resolved: z.boolean().optional(),
  })
  .refine((v) => v.body !== undefined || v.resolved !== undefined, "Nothing to change");

export const PATCH = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, commentId } = await params;
  const input = await readJson(req, UpdateComment);
  return NextResponse.json({
    comment: await updateComment(db(), projectId, commentId, userId, input),
  });
});

export const DELETE = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, commentId } = await params;
  await deleteComment(db(), projectId, commentId, userId);
  return new NextResponse(null, { status: 204 });
});
