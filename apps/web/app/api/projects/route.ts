import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";
import { createProject, listProjects } from "@/lib/server/projects";

const CreateProject = z.object({ name: z.string().trim().min(1, "Name is required").max(80) });

export const GET = route(async () => {
  const userId = await requireUserId();
  return NextResponse.json({ projects: await listProjects(db(), userId) });
});

export const POST = route(async (req) => {
  const userId = await requireUserId();
  const { name } = await readJson(req, CreateProject);
  return NextResponse.json({ project: await createProject(db(), userId, name) }, { status: 201 });
});
