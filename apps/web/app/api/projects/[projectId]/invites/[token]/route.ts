import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { requireUserId, route } from "@/lib/server/http";
import { revokeInvite } from "@/lib/server/projects";

type Ctx = { params: Promise<{ projectId: string; token: string }> };

export const DELETE = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId, token } = await params;
  await revokeInvite(db(), projectId, userId, token);
  return new NextResponse(null, { status: 204 });
});
