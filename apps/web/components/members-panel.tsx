"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Member = {
  role: "OWNER" | "EDITOR" | "VIEWER";
  user: { id: string; name: string; avatarUrl: string | null; color: string };
};

export function MembersPanel(props: {
  projectId: string;
  members: Member[];
  currentUserId: string;
  isOwner: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function call(method: "PATCH" | "DELETE", userId: string, body?: unknown) {
    setError(null);
    const res = await fetch(`/api/projects/${props.projectId}/members/${userId}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      setError(((await res.json()) as { error?: string }).error ?? "Request failed");
      return false;
    }
    return true;
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-3xl font-extrabold tracking-[-0.035em] text-ink">Members</h2>
      <ul className="divide-y-2 divide-ink/10 overflow-hidden rounded-2xl border-2 border-ink/10 bg-white/70">
        {props.members.map(({ role, user }) => {
          const self = user.id === props.currentUserId;
          return (
            <li key={user.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
              <span className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: user.color }}
                />
                {user.name}
                {self && <span className="text-muted-foreground">(you)</span>}
              </span>
              <span className="flex items-center gap-3">
                {props.isOwner && role !== "OWNER" ? (
                  <select
                    aria-label={`Role for ${user.name}`}
                    className="rounded-lg border-2 border-ink/15 bg-white/70 px-2.5 py-1.5 text-ink focus:border-ink focus:outline-none"
                    value={role}
                    onChange={async (e) => {
                      if (await call("PATCH", user.id, { role: e.target.value })) router.refresh();
                    }}
                  >
                    <option value="EDITOR">Editor</option>
                    <option value="VIEWER">Viewer</option>
                  </select>
                ) : (
                  <span className="text-muted-foreground">{role.toLowerCase()}</span>
                )}
                {role !== "OWNER" && (props.isOwner || self) && (
                  <button
                    className="font-medium text-coral-ink hover:underline"
                    onClick={async () => {
                      if (!(await call("DELETE", user.id))) return;
                      if (self) router.push("/dashboard");
                      else router.refresh();
                    }}
                  >
                    {self ? "Leave" : "Remove"}
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {error && <p className="text-sm font-medium text-coral-ink">{error}</p>}
    </section>
  );
}
