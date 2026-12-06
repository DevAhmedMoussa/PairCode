"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function CreateProjectForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const res = await fetch("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name }),
        });
        setBusy(false);
        const body = (await res.json()) as { project?: { id: string }; error?: string };
        if (!res.ok || !body.project) {
          setError(body.error ?? "Could not create the project");
          return;
        }
        router.push(`/p/${body.project.id}`);
      }}
    >
      <input
        className="flex-1 rounded-md border border-border bg-transparent px-3 py-2 text-sm"
        placeholder="New project name"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        aria-label="Project name"
      />
      <button
        disabled={busy || name.trim() === ""}
        className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
      >
        Create
      </button>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </form>
  );
}
