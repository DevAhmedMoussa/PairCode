"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { panelList, primaryButton, smallField } from "@/lib/ui";

type Invite = {
  token: string;
  role: "OWNER" | "EDITOR" | "VIEWER";
  expiresAt: string;
  maxUses: number | null;
  uses: number;
};

export function InvitesPanel({ projectId, invites }: { projectId: string; invites: Invite[] }) {
  const router = useRouter();
  const [role, setRole] = useState<"EDITOR" | "VIEWER">("EDITOR");
  const [days, setDays] = useState(7);
  const [maxUses, setMaxUses] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const linkFor = (token: string) => `${window.location.origin}/invite/${token}`;

  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-display text-2xl font-bold tracking-[-0.03em] text-ink">Invite links</h2>
      <form
        className="flex flex-wrap items-end gap-3 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          const res = await fetch(`/api/projects/${projectId}/invites`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              role,
              expiresInDays: days,
              maxUses: maxUses ? Number(maxUses) : null,
            }),
          });
          if (!res.ok) {
            setError(((await res.json()) as { error?: string }).error ?? "Could not create invite");
            return;
          }
          router.refresh();
        }}
      >
        <label className="flex flex-col gap-1">
          Role
          <select
            className={smallField}
            value={role}
            onChange={(e) => setRole(e.target.value as "EDITOR" | "VIEWER")}
          >
            <option value="EDITOR">Editor</option>
            <option value="VIEWER">Viewer</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Expires in (days)
          <input
            type="number"
            min={1}
            max={30}
            className={`w-24 ${smallField}`}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </label>
        <label className="flex flex-col gap-1">
          Max uses (optional)
          <input
            type="number"
            min={1}
            max={100}
            className={`w-24 ${smallField}`}
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value)}
          />
        </label>
        <button className={primaryButton}>Create link</button>
      </form>
      {error && <p className="text-sm font-medium text-coral-ink">{error}</p>}
      {invites.length > 0 && (
        <ul className={`${panelList} text-sm`}>
          {invites.map((inv) => (
            <li key={inv.token} className="flex items-center justify-between gap-3 px-4 py-2">
              <span className="text-ink-soft">
                <span
                  className={`pc-flag mr-2 ${inv.role === "VIEWER" ? "bg-butter text-night" : "bg-lagoon text-on-accent"}`}
                >
                  {inv.role.toLowerCase()}
                </span>
                expires {new Date(inv.expiresAt).toLocaleDateString()} · used {inv.uses}
                {inv.maxUses ? `/${inv.maxUses}` : ""}
              </span>
              <span className="flex gap-3">
                <button
                  className="font-medium hover:underline"
                  onClick={async () => {
                    await navigator.clipboard.writeText(linkFor(inv.token));
                    setCopied(`link:${inv.token}`);
                  }}
                >
                  {copied === `link:${inv.token}` ? "Copied" : "Copy link"}
                </button>
                <button
                  className="font-medium hover:underline"
                  title="Just the code, for the “Join with a code” box"
                  onClick={async () => {
                    await navigator.clipboard.writeText(inv.token);
                    setCopied(`code:${inv.token}`);
                  }}
                >
                  {copied === `code:${inv.token}` ? "Copied" : "Copy code"}
                </button>
                <button
                  className="font-medium text-coral-ink hover:underline"
                  onClick={async () => {
                    await fetch(`/api/projects/${projectId}/invites/${inv.token}`, {
                      method: "DELETE",
                    });
                    router.refresh();
                  }}
                >
                  Revoke
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
