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
    <section
      aria-label="Start a project"
      className="rounded-3xl border-2 border-ink bg-white/80 p-5 shadow-[6px_6px_0_var(--ink)] sm:p-6"
    >
      <div role="tablist" aria-label="How to start" className="mb-4 flex flex-wrap gap-1.5">
        {MODES.map((m) => (
          <button
            key={m.id}
            role="tab"
            type="button"
            aria-selected={mode === m.id}
            onClick={() => setMode(m.id)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-semibold transition-colors ${
              mode === m.id ? "bg-ink text-chalk" : "text-ink-soft hover:bg-chalk-2 hover:text-ink"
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
