import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppHeader, Crumb } from "@/components/app-header";
import Workspace from "@/components/workspace/workspace-loader";
import { db } from "@/lib/server/db";
import { HttpError, ensureProjectTree, getProjectForMember } from "@/lib/server/projects";
import { userColor } from "@/lib/server/user-color";

type Props = { params: Promise<{ projectId: string }> };

async function load(projectId: string, userId: string) {
  try {
    const project = await getProjectForMember(db(), projectId, userId);
    await ensureProjectTree(db(), project.id); // one-time upgrade of Phase 2 projects
    return project;
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) notFound();
    throw err;
  }
}

export default async function ProjectPage({ params }: Props) {
  const { projectId } = await params;
  const session = await auth();
  if (!session?.user?.id) redirect(`/?next=/p/${projectId}`);
  const [project, color] = await Promise.all([
    load(projectId, session.user.id),
    userColor(session.user.id),
  ]);

  return (
    <div className="pc-night flex h-screen flex-col">
      <AppHeader name={session.user.name} color={color}>
        <Crumb />
        <span className="truncate font-medium text-neutral-100">{project.name}</span>
        <Link
          href={`/p/${project.id}/settings`}
          className="shrink-0 rounded-lg bg-hl/[0.04] px-2.5 py-1 text-xs text-neutral-300 ring-1 ring-hl/[0.08] transition-colors hover:bg-hl/[0.08] hover:text-neutral-50"
        >
          {project.role === "OWNER" ? "Invite & settings" : "Settings"}
        </Link>
      </AppHeader>
      <div className="min-h-0 flex-1">
        <Workspace projectId={project.id} role={project.role} projectName={project.name} />
      </div>
    </div>
  );
}
