"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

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
      <h2 className="text-lg font-semibold">Invite links</h2>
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
            className="rounded border border-border bg-transparent px-2 py-1"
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
            className="w-24 rounded border border-border bg-transparent px-2 py-1"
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
            className="w-24 rounded border border-border bg-transparent px-2 py-1"
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value)}
          />
        </label>
        <button className="rounded-md bg-primary px-4 py-1.5 font-medium text-primary-foreground">
          Create link
        </button>
      </form>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {invites.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border text-sm">
          {invites.map((inv) => (
            <li key={inv.token} className="flex items-center justify-between gap-3 px-4 py-2">
              <span>
                {inv.role.toLowerCase()} · expires {new Date(inv.expiresAt).toLocaleDateString()} ·
                used {inv.uses}
                {inv.maxUses ? `/${inv.maxUses}` : ""}
              </span>
              <span className="flex gap-3">
                <button
                  className="hover:underline"
                  onClick={async () => {
                    await navigator.clipboard.writeText(linkFor(inv.token));
                    setCopied(inv.token);
                  }}
                >
                  {copied === inv.token ? "Copied" : "Copy link"}
                </button>
                <button
                  className="text-red-500 hover:underline"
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
