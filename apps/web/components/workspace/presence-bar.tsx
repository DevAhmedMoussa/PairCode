"use client";

import type { ReactNode } from "react";
import { baseName } from "@paircode/protocol";
import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { Avatar } from "./avatar";

/**
 * Who is here, which file each person has open, and who is typing. Clicking someone
 * follows them (clicking again stops). "Bring everyone here" asks the room to follow you.
 */
export function PresenceBar(props: {
  controller: WorkspaceController;
  state: WorkspaceState;
  readOnly: boolean;
  /** Extra controls at the end of the bar (side-panel buttons, export). */
  children?: ReactNode;
}) {
  const { controller, state, readOnly, children } = props;
  const others = state.people.filter((p) => p.user.id !== state.selfUserId);

  return (
    <div className="flex h-11 shrink-0 items-center gap-3 border-b border-neutral-800 px-3 text-xs">
      <span
        data-testid="status"
        className={`rounded px-2 py-0.5 ${
          state.status === "connected"
            ? "bg-emerald-900/60 text-emerald-300"
            : "bg-amber-900/60 text-amber-300"
        }`}
      >
        {state.status}
      </span>
      {state.offlineCopy && <span className="text-neutral-400">showing local copy</span>}
      {readOnly && (
        <span className="rounded bg-neutral-800 px-2 py-0.5 text-neutral-300">view only</span>
      )}

      <ul className="ml-auto flex min-w-0 items-center gap-1.5" aria-label="People in this project">
        {state.people.map((p) => {
          const self = p.user.id === state.selfUserId;
          const followed = state.following === p.user.id;
          const file = controller.pathOf(p.activeFileId);
          const typing = controller.isTyping(p);
          return (
            <li key={p.user.id}>
              <button
                type="button"
                data-testid="person"
                data-user-id={p.user.id}
                data-following={followed ? "true" : undefined}
                disabled={self}
                onClick={() => controller.follow(followed ? null : p.user.id)}
                title={
                  self
                    ? `${p.user.name} (you)`
                    : `${followed ? "Stop following" : "Follow"} ${p.user.name}${file ? ` · ${file}` : ""}`
                }
                className={`flex max-w-56 items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-0.5 transition-colors ${
                  followed
                    ? "border-sky-400 bg-sky-950/60"
                    : "border-neutral-700 enabled:hover:border-neutral-500"
                }`}
              >
                <Avatar user={p.user} size={20} />
                <span className="truncate font-medium">{self ? "You" : p.user.name}</span>
                {file && (
                  <span className="truncate font-mono text-[11px] text-neutral-400">
                    {baseName(file)}
                  </span>
                )}
                {typing && (
                  <span className="flex gap-0.5" aria-label="typing" data-testid="typing">
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className="h-1 w-1 animate-bounce rounded-full bg-neutral-300"
                        style={{ animationDelay: `${i * 120}ms` }}
                      />
                    ))}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {others.length > 0 && (
        <button
          type="button"
          onClick={() => controller.summonEveryone()}
          className="shrink-0 rounded-md border border-neutral-700 px-2.5 py-1 hover:border-neutral-500"
        >
          Bring everyone here
        </button>
      )}
      {children}
    </div>
  );
}
