import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import { pushProject } from "@/lib/server/github";
import { readJson, requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string }> };
const Push = z.object({ message: z.string().max(2000) });

/** Commits the project's saved files to the connected repository. */
export const POST = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const { message } = await readJson(req, Push);
  return NextResponse.json(await pushProject(db(), projectId, userId, message));
});

export const maxDuration = 60;
