"use client";

import { baseName } from "@paircode/protocol";
import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { PeopleDots } from "./avatar";
import { FileIcon } from "./file-icon";

export function TabsBar(props: { controller: WorkspaceController; state: WorkspaceState }) {
  const { controller, state } = props;
  if (state.tabs.length === 0) return null;
  return (
    <div
      role="tablist"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-white/[0.06] px-2 py-1.5 text-xs"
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
            className={`group flex h-7 shrink-0 items-center gap-1.5 rounded-lg pr-1 pl-2.5 transition-colors ${
              active
                ? "bg-white/[0.07] text-neutral-50 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.07)]"
                : "bg-white/[0.025] text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200"
            }`}
          >
            <FileIcon path={path} />
            <button type="button" onClick={() => controller.activate(id)}>
              {baseName(path)}
            </button>
            <PeopleDots users={here} />
            <button
              type="button"
              aria-label={`Close ${baseName(path)}`}
              onClick={() => controller.closeTab(id)}
              className={`grid h-5 w-5 place-items-center rounded-md text-neutral-500 hover:bg-neutral-700 hover:text-neutral-100 ${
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
