"use client";

import { baseName } from "@paircode/protocol";
import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { PeopleDots } from "./avatar";

export function TabsBar(props: { controller: WorkspaceController; state: WorkspaceState }) {
  const { controller, state } = props;
  if (state.tabs.length === 0) return null;
  return (
    <div
      role="tablist"
      className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-neutral-800 bg-night px-2.5 py-2 text-xs [scrollbar-width:thin]"
    >
      {state.tabs.map((id) => {
        const path = controller.pathOf(id) ?? "";
        const active = id === state.activeId;
        const here = state.people
          .filter((p) => p.user.id !== state.selfUserId && p.activeFileId === id)
          .map((p) => p.user);
        return (
          <div
            key={id}
            role="tab"
            aria-selected={active}
            data-testid="tab"
            data-path={path}
            title={path}
            className={`group flex h-8 shrink-0 items-center gap-1.5 rounded-xl border pr-1 pl-3 transition-colors ${
              active
                ? "border-neutral-700 bg-neutral-800/80 text-neutral-50 shadow-sm shadow-black/30"
                : "border-transparent bg-night-2 text-neutral-400 hover:border-neutral-800 hover:bg-neutral-800/40 hover:text-neutral-200"
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? "bg-coral" : "bg-neutral-600"}`}
            />
            <button type="button" className="font-mono" onClick={() => controller.activate(id)}>
              {baseName(path)}
            </button>
            <PeopleDots users={here} />
            <button
              type="button"
              aria-label={`Close ${baseName(path)}`}
              onClick={() => controller.closeTab(id)}
              className={`grid h-5 w-5 place-items-center rounded-lg text-neutral-500 hover:bg-neutral-700 hover:text-neutral-100 ${
                active ? "opacity-80" : "opacity-0 group-hover:opacity-80 focus-visible:opacity-100"
              }`}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
