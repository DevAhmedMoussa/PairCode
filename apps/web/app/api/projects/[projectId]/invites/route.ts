import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";
import { createInvite, listInvites } from "@/lib/server/projects";

type Ctx = { params: Promise<{ projectId: string }> };

const CreateInvite = z.object({
  role: z.enum(["EDITOR", "VIEWER"]),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  maxUses: z.number().int().min(1).max(100).nullable().default(null),
});

export const GET = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  return NextResponse.json({ invites: await listInvites(db(), projectId, userId) });
});

export const POST = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const input = await readJson(req, CreateInvite);
  return NextResponse.json(
    { invite: await createInvite(db(), projectId, userId, input) },
    { status: 201 },
  );
});
