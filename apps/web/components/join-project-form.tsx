"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { parseInviteCode } from "@/lib/invite-code";

/** "Join with an invite code": paste the link or the code a project owner sent you. */
export function JoinProjectForm() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        const code = parseInviteCode(value);
        if (!code) {
          setError("That doesn't look like an invite link or code.");
          return;
        }
        // The invite page shows the project and role, and asks you to accept.
        router.push(`/invite/${code}`);
      }}
    >
      <div className="flex gap-2">
        <input
          className="flex-1 rounded-md border border-border bg-transparent px-3 py-2 font-mono text-sm"
          placeholder="Paste an invite link or code"
          value={value}
          maxLength={400}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          aria-label="Invite link or code"
        />
        <button
          disabled={value.trim() === ""}
          className="rounded-md border border-border px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          Join project
        </button>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </form>
  );
}
