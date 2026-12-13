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
        <section className="flex flex-col gap-6" aria-labelledby="projects-heading">
          <h1
            id="projects-heading"
            className="font-display text-5xl font-extrabold tracking-[-0.045em] text-ink sm:text-6xl"
          >
            {firstName ? `Hi ${firstName}.` : "Your projects"}
          </h1>
          {projects.length === 0 ? (
            <div className="rounded-3xl border-2 border-dashed border-ink/25 p-8 text-ink-soft">
              <p className="font-display text-2xl font-bold tracking-tight text-ink">
                Nothing here yet.
              </p>
              <p className="mt-2 max-w-md">
                Start a project, then send someone the invite link from its settings. Got a code
                from a friend? Paste it under &ldquo;Join with a code&rdquo;.
              </p>
            </div>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2" aria-label="Your projects">
              {projects.map((p) => (
                <li key={p.id}>
                  <Link
                    href={`/p/${p.id}`}
                    className="group relative flex h-full flex-col gap-6 overflow-hidden rounded-2xl border-2 border-ink/10 bg-white/70 p-5 pl-6 transition-[transform,border-color,box-shadow] hover:-translate-y-1 hover:border-ink hover:shadow-[5px_5px_0_var(--ink)]"
                  >
                    {/* Role stripe: coral = you own it, lagoon = you edit, butter = you watch. */}
                    <span
                      aria-hidden
                      className="absolute inset-y-0 left-0 w-1.5"
                      style={{ backgroundColor: ROLE_COLOR[p.role] }}
                    />
                    <span className="font-display text-2xl leading-tight font-bold tracking-[-0.03em] break-words text-ink">
                      {p.name}
                    </span>
                    <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-ink-soft">
                      <span
                        className="pc-flag"
                        style={{
                          backgroundColor: ROLE_COLOR[p.role],
                          color: p.role === "VIEWER" ? "var(--ink)" : "white",
                        }}
                      >
                        {ROLE_LABEL[p.role]}
                      </span>
                      <span>
                        {p.members} {p.members === 1 ? "person" : "people"}
                      </span>
                      <span>since {started.format(p.createdAt)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className="lg:sticky lg:top-8 lg:mt-[5.25rem]">
          <StartPanel />
        </aside>
      </main>
    </div>
  );
}
