import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppHeader, Crumb } from "@/components/app-header";
import { InvitesPanel } from "@/components/invites-panel";
import { MembersPanel } from "@/components/members-panel";
import { ThemePicker } from "@/components/theme-picker";
import { db } from "@/lib/server/db";
import { HttpError, getProjectForMember, listInvites, listMembers } from "@/lib/server/projects";
import { userColor } from "@/lib/server/user-color";
import { ACCENT_COOKIE, THEME_COOKIE, parseAccent, parseTheme } from "@/lib/theme";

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
  const color = await userColor(userId);
  const jar = await cookies();
  const theme = parseTheme(jar.get(THEME_COOKIE)?.value);
  const accent = parseAccent(jar.get(ACCENT_COOKIE)?.value);

  return (
    <>
      <AppHeader name={session.user.name} color={color}>
        <Crumb />
        <Link href={`/p/${project.id}`} className="truncate font-semibold hover:underline">
          {project.name}
        </Link>
        <Crumb />
        <span className="text-ink-soft">Settings</span>
      </AppHeader>
      <main className="mx-auto flex max-w-2xl flex-col gap-12 px-5 pt-8 pb-16 sm:px-8">
        <ThemePicker initial={theme} initialAccent={accent} />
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
