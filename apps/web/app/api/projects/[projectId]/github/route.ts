import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import {
  connectRepo,
  createAndConnectRepo,
  disconnectRepo,
  githubStatus,
} from "@/lib/server/github";
import { readJson, requireUserId, route } from "@/lib/server/http";

type Ctx = { params: Promise<{ projectId: string }> };

export const GET = route(async (_req, { params }: Ctx) => {
  const { projectId } = await params;
  return NextResponse.json(await githubStatus(db(), projectId, await requireUserId()));
});

const Connect = z.union([
  z.object({
    owner: z.string().trim().min(1).max(39),
    name: z.string().trim().min(1).max(100),
    branch: z.string().trim().max(200).optional(),
  }),
  z.object({ create: z.string().trim().min(1).max(100), private: z.boolean() }),
]);

/** Connects the project to a repository (or creates one). Owners only. */
export const PUT = route(async (req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const input = await readJson(req, Connect);
  const repo =
    "create" in input
      ? await createAndConnectRepo(db(), projectId, userId, {
          name: input.create,
          private: input.private,
        })
      : await connectRepo(db(), projectId, userId, input);
  return NextResponse.json({ repo });
});

export const DELETE = route(async (_req, { params }: Ctx) => {
  const { projectId } = await params;
  await disconnectRepo(db(), projectId, await requireUserId());
  return NextResponse.json({ ok: true });
});
