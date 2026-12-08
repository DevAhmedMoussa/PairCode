import { NextResponse } from "next/server";
import { z } from "zod";
import { LIMITS_PHASE5, listChat, postChat } from "@/lib/server/collab";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string }> };

const PostChat = z.object({
  body: z.string().trim().min(1).max(LIMITS_PHASE5.chatLength),
});

/** `?after={id}` returns only newer messages (used after a refresh nudge). */
export const GET = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const after = new URL(req.url).searchParams.get("after") ?? undefined;
  return NextResponse.json({ messages: await listChat(db(), projectId, userId, after) });
});

export const POST = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const { body } = await readJson(req, PostChat);
  return NextResponse.json(
    { message: await postChat(db(), projectId, userId, body) },
    { status: 201 },
  );
});
