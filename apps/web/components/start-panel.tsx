"use client";

import { useState } from "react";
import { CreateProjectForm } from "./create-project-form";
import { ImportProjectForm } from "./import-project-form";
import { JoinProjectForm } from "./join-project-form";

const MODES = [
  {
    id: "new",
    label: "New project",
    hint: "An empty project with one file. Invite people from its settings.",
  },
  {
    id: "import",
    label: "From GitHub",
    hint: "Copies a public repository's files into a new project.",
  },
  {
    id: "join",
    label: "Join with a code",
    hint: "Paste the invite link or code a project owner sent you.",
  },
] as const;

type Mode = (typeof MODES)[number]["id"];

/** Create, import or join: one panel, three ways in. */
export function StartPanel({ initial = "new" }: { initial?: Mode }) {
  const [mode, setMode] = useState<Mode>(initial);
  const current = MODES.find((m) => m.id === mode) ?? MODES[0];
  return (
    <section aria-label="Start a project" className="pc-panel p-5 sm:p-6">
      <div
        role="tablist"
        aria-label="How to start"
        className="mb-4 flex flex-wrap gap-1 rounded-lg bg-hl/[0.04] p-1"
      >
        {MODES.map((m) => (
          <button
            key={m.id}
            role="tab"
            type="button"
            aria-selected={mode === m.id}
            onClick={() => setMode(m.id)}
            className={`flex-1 rounded-md px-2 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
              mode === m.id
                ? "bg-night-2 text-ink shadow-sm ring-1 ring-hl/[0.08]"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="flex flex-col gap-3">
        <p className="text-sm text-ink-soft">{current.hint}</p>
        {mode === "new" && <CreateProjectForm />}
        {mode === "import" && <ImportProjectForm />}
        {mode === "join" && <JoinProjectForm />}
      </div>
    </section>
  );
}
