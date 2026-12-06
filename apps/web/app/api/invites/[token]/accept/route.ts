import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { requireUserId, route } from "@/lib/server/http";
import { acceptInvite } from "@/lib/server/projects";

type Ctx = { params: Promise<{ token: string }> };

export const POST = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { token } = await params;
  return NextResponse.json(await acceptInvite(db(), token, userId));
});
