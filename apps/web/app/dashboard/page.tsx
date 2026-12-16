import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppHeader } from "@/components/app-header";
import { StartPanel } from "@/components/start-panel";
import { db } from "@/lib/server/db";
import { listProjects } from "@/lib/server/projects";
import { userColor } from "@/lib/server/user-color";
import { ROLE_COLOR } from "@/lib/ui";

export const metadata = { title: "Projects · PairCode" };

const ROLE_LABEL = { OWNER: "owner", EDITOR: "editor", VIEWER: "viewer" } as const;
const started = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/");
  const [projects, color] = await Promise.all([
    listProjects(db(), session.user.id),
    userColor(session.user.id),
  ]);
  const firstName = session.user.name?.split(" ")[0];

  return (
    <div className="min-h-screen">
      <AppHeader name={session.user.name} color={color} />
      <main className="mx-auto grid max-w-6xl gap-10 px-5 pt-8 pb-16 sm:px-8 lg:grid-cols-[minmax(0,1fr)_25rem] lg:items-start">
        <section className="flex flex-col gap-8" aria-labelledby="projects-heading">
          <h1
            id="projects-heading"
            className="font-display text-4xl font-extrabold tracking-[-0.04em] text-ink sm:text-5xl"
          >
            {firstName ? `Hi ${firstName}.` : "Your projects"}
          </h1>
          {projects.length === 0 ? (
            <p className="border-y border-hl/[0.06] py-8 text-ink-soft">
              No projects yet. Start one, or join with a code.
            </p>
          ) : (
            <ul
              className="divide-y divide-hl/[0.06] border-y border-hl/[0.06]"
              aria-label="Your projects"
            >
              {projects.map((p) => (
                <li key={p.id}>
                  <Link
                    href={`/p/${p.id}`}
                    className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 px-1 py-3.5 transition-colors hover:bg-hl/[0.025] sm:grid-cols-[minmax(0,1fr)_6rem_5.5rem_7rem]"
                  >
                    <span className="truncate text-[15px] font-medium text-ink group-hover:text-neutral-50">
                      {p.name}
                    </span>
                    {/* Role: coral = you own it, lagoon = you edit, butter = you watch. */}
                    <span className="flex items-center gap-1.5 text-xs text-ink-soft">
                      <span
                        aria-hidden
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: ROLE_COLOR[p.role] }}
                      />
                      {ROLE_LABEL[p.role]}
                    </span>
                    <span className="font-mono text-xs text-ink-soft max-sm:hidden">
                      {p.members} {p.members === 1 ? "person" : "people"}
                    </span>
                    <span className="text-right font-mono text-xs text-ink-soft max-sm:hidden">
                      {started.format(p.createdAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className="lg:sticky lg:top-8 lg:mt-[5.75rem]">
          <StartPanel />
        </aside>
      </main>
    </div>
  );
}
