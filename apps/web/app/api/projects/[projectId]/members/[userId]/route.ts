import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";
import { changeRole, removeMember } from "@/lib/server/projects";

type Ctx = { params: Promise<{ projectId: string; userId: string }> };

const ChangeRole = z.object({ role: z.enum(["EDITOR", "VIEWER"]) });

export const PATCH = route(async (req, { params }: Ctx) => {
  const actorId = await requireUserId();
  const { projectId, userId } = await params;
  const { role } = await readJson(req, ChangeRole);
  await changeRole(db(), projectId, actorId, userId, role);
  return new NextResponse(null, { status: 204 });
});

export const DELETE = route(async (_req, { params }: Ctx) => {
  const actorId = await requireUserId();
  const { projectId, userId } = await params;
  await removeMember(db(), projectId, actorId, userId);
  return new NextResponse(null, { status: 204 });
});
