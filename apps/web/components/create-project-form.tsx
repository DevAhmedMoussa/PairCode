"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { field, primaryButton } from "@/lib/ui";

export function CreateProjectForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="flex flex-col gap-2 sm:flex-row"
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
        className={field}
        placeholder="Name it, e.g. weekend-game"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        aria-label="Project name"
      />
      <button disabled={busy || name.trim() === ""} className={primaryButton}>
        Create project
      </button>
      {error && <p className="text-sm font-medium text-coral-ink">{error}</p>}
    </form>
  );
}
