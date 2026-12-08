"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Result = {
  projectId?: string;
  imported?: number;
  skipped?: Array<{ path: string; reason: string }>;
  skippedCount?: number;
  error?: string;
};

/** "New project from GitHub": imports a public repository into a new project. */
export function ImportProjectForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Result | null>(null);

  return (
    <div className="flex flex-col gap-2">
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          setReport(null);
          const res = await fetch("/api/projects/import", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ url }),
          }).catch(() => null);
          const body = ((await res?.json().catch(() => ({}))) ?? {}) as Result;
          setBusy(false);
          if (!res?.ok || !body.projectId) {
            setError(body.error ?? "Could not import the repository");
            return;
          }
          if (body.skippedCount) {
            // Show what was left out before opening the project.
            setReport(body);
            return;
          }
          router.push(`/p/${body.projectId}`);
        }}
      >
        <input
          className="flex-1 rounded-md border border-border bg-transparent px-3 py-2 text-sm"
          placeholder="https://github.com/owner/repo"
          value={url}
          maxLength={400}
          onChange={(e) => setUrl(e.target.value)}
          aria-label="Public GitHub repository URL"
        />
        <button
          disabled={busy || url.trim() === ""}
          className="rounded-md border border-border px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          {busy ? "Importing…" : "Import from GitHub"}
        </button>
      </form>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {report?.projectId && (
        <div className="rounded-md border border-border p-3 text-sm" role="status">
          <p>
            Imported {report.imported} files. Skipped {report.skippedCount}:
          </p>
          <ul className="my-2 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-muted-foreground">
            {report.skipped?.map((s) => (
              <li key={s.path}>
                <span className="font-mono">{s.path}</span>: {s.reason}
              </li>
            ))}
            {(report.skippedCount ?? 0) > (report.skipped?.length ?? 0) && <li>…and more</li>}
          </ul>
          <button
            type="button"
            onClick={() => router.push(`/p/${report.projectId}`)}
            className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground"
          >
            Open project
          </button>
        </div>
      )}
    </div>
  );
}
