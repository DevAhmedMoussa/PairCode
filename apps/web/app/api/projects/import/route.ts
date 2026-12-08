import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/server/db";
import { readJson, requireUserId, route } from "@/lib/server/http";
import { importFromGithub } from "@/lib/server/transfer";

const Import = z.object({ url: z.string().trim().min(1).max(400) });

/** Creates a new project from a public GitHub repository. */
export const POST = route(async (req) => {
  const userId = await requireUserId();
  const { url } = await readJson(req, Import);
  return NextResponse.json(await importFromGithub(db(), userId, url), { status: 201 });
});

// Downloading and unpacking a repository can take a while.
export const maxDuration = 60;
