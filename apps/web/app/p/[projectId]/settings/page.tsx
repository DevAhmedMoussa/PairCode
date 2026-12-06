import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppHeader } from "@/components/app-header";
import { InvitesPanel } from "@/components/invites-panel";
import { MembersPanel } from "@/components/members-panel";
import { db } from "@/lib/server/db";
import { HttpError, getProjectForMember, listInvites, listMembers } from "@/lib/server/projects";

type Props = { params: Promise<{ projectId: string }> };

export default async function SettingsPage({ params }: Props) {
  const { projectId } = await params;
  const session = await auth();
  if (!session?.user?.id) redirect("/");
  const userId = session.user.id;

  let project;
  try {
    project = await getProjectForMember(db(), projectId, userId);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) notFound();
    throw err;
  }
  const isOwner = project.role === "OWNER";
  const members = await listMembers(db(), projectId, userId);
  const invites = isOwner ? await listInvites(db(), projectId, userId) : [];

  return (
    <>
      <AppHeader name={session.user.name}>
        <span className="text-sm text-muted-foreground">/</span>
        <Link href={`/p/${project.id}`} className="text-sm font-medium hover:underline">
          {project.name}
        </Link>
        <span className="text-sm text-muted-foreground">/ Settings</span>
      </AppHeader>
      <main className="mx-auto flex max-w-2xl flex-col gap-8 p-8">
        <MembersPanel
          projectId={project.id}
          members={members}
          currentUserId={userId}
          isOwner={isOwner}
        />
        {isOwner && (
          <InvitesPanel
            projectId={project.id}
            invites={invites.map((i) => ({ ...i, expiresAt: i.expiresAt.toISOString() }))}
          />
        )}
      </main>
    </>
  );
}
