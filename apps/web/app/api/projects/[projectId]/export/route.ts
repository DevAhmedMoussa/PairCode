import { db } from "@/lib/server/db";
import { requireUserId, route } from "@/lib/server/http";
import { exportProject } from "@/lib/server/transfer";

type Ctx = { params: Promise<{ projectId: string }> };

/** Downloads the project as a zip (saved state). Any member may export. */
export const GET = route(async (_req, { params }: Ctx) => {
  const userId = await requireUserId();
  const { projectId } = await params;
  const { filename, zip } = await exportProject(db(), projectId, userId);
  return new Response(new Uint8Array(zip), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
});
