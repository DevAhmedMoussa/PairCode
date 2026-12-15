import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import { confirmPull } from "@/lib/server/github";
import { readJson, requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string }> };
const Confirm = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) });

/** The pulled changes are in the live project: record that it now matches the commit. */
export const POST = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const { sha } = await readJson(req, Confirm);
  await confirmPull(db(), projectId, userId, sha);
  return NextResponse.json({ ok: true });
});
