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
      className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-neutral-800 bg-night-2 text-xs"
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
            className={`group flex items-center gap-2 border-r border-neutral-800 pr-1 pl-3 ${
              active
                ? "bg-night text-neutral-100 shadow-[inset_0_2px_0_var(--coral)]"
                : "text-neutral-400 hover:bg-neutral-900"
            }`}
          >
            <button type="button" className="font-mono" onClick={() => controller.activate(id)}>
              {baseName(path)}
            </button>
            <PeopleDots users={here} />
            <button
              type="button"
              aria-label={`Close ${baseName(path)}`}
              onClick={() => controller.closeTab(id)}
              className="rounded px-1 text-neutral-500 opacity-60 group-hover:opacity-100 hover:bg-neutral-700 hover:text-neutral-100"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
