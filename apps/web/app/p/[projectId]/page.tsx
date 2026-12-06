import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppHeader } from "@/components/app-header";
import CollaborativeEditor from "@/components/collaborative-editor-loader";
import { db } from "@/lib/server/db";
import { HttpError, getProjectForMember, mainFileId } from "@/lib/server/projects";

type Props = { params: Promise<{ projectId: string }> };

async function load(projectId: string, userId: string) {
  try {
    return await getProjectForMember(db(), projectId, userId);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) notFound();
    throw err;
  }
}

export default async function ProjectPage({ params }: Props) {
  const { projectId } = await params;
  const session = await auth();
  if (!session?.user?.id) redirect(`/?next=/p/${projectId}`);
  const project = await load(projectId, session.user.id);

  return (
    <div className="flex h-screen flex-col">
      <AppHeader name={session.user.name}>
        <span className="text-sm text-muted-foreground">/</span>
        <span className="text-sm font-medium">{project.name}</span>
        <Link
          href={`/p/${project.id}/settings`}
          className="text-sm text-muted-foreground hover:underline"
        >
          Settings
        </Link>
      </AppHeader>
      <div className="min-h-0 flex-1">
        <CollaborativeEditor
          projectId={project.id}
          fileId={mainFileId(project.id)}
          role={project.role}
        />
      </div>
    </div>
  );
}
