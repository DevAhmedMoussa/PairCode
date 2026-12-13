"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function AcceptInviteButton({ token }: { token: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <button
        className="rounded-xl bg-ink px-5 py-2.5 text-[15px] font-semibold text-chalk shadow-[4px_4px_0_var(--lagoon)] transition-transform hover:-translate-y-0.5"
        onClick={async () => {
          const res = await fetch(`/api/invites/${token}/accept`, { method: "POST" });
          const body = (await res.json()) as { projectId?: string; error?: string };
          if (!res.ok || !body.projectId) {
            setError(body.error ?? "Could not accept the invite");
            return;
          }
          router.push(`/p/${body.projectId}`);
        }}
      >
        Join project
      </button>
      {error && <p className="text-sm font-medium text-coral-ink">{error}</p>}
    </div>
  );
}
