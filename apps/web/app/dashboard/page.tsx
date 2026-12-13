import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppHeader } from "@/components/app-header";
import { CreateProjectForm } from "@/components/create-project-form";
import { ImportProjectForm } from "@/components/import-project-form";
import { JoinProjectForm } from "@/components/join-project-form";
import { db } from "@/lib/server/db";
import { listProjects } from "@/lib/server/projects";

export const metadata = { title: "Projects · PairCode" };

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/");
  const projects = await listProjects(db(), session.user.id);

  return (
    <>
      <AppHeader name={session.user.name} />
      <main className="mx-auto flex max-w-2xl flex-col gap-6 p-8">
        <h1 className="text-2xl font-semibold">Your projects</h1>
        <CreateProjectForm />
        <ImportProjectForm />
        <JoinProjectForm />
        {projects.length === 0 ? (
          <p className="text-muted-foreground">
            No projects yet. Create one, or open an invite link.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {projects.map((p) => (
              <li key={p.id} className="flex items-center justify-between px-4 py-3">
                <Link href={`/p/${p.id}`} className="font-medium hover:underline">
                  {p.name}
                </Link>
                <span className="text-xs text-muted-foreground">
                  {p.role.toLowerCase()} · {p.members} {p.members === 1 ? "member" : "members"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
