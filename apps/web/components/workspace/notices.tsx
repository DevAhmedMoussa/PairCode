"use client";

import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { Avatar } from "./avatar";

/** The "Stopped following" toast (with Resume) and the "Ana wants you to follow" prompt. */
export function Notices(props: { controller: WorkspaceController; state: WorkspaceState }) {
  const { controller, state } = props;
  const { toast, summon } = state;
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2">
      {summon && (
        <div
          role="alertdialog"
          aria-label="Follow request"
          data-testid="summon"
          className="pointer-events-auto flex items-center gap-3 rounded-lg border border-sky-700 bg-neutral-900 p-3 text-sm shadow-xl"
        >
          <Avatar user={summon.from} />
          <span className="flex-1">
            <strong>{summon.from.name}</strong> wants you to follow
          </span>
          <button
            type="button"
            onClick={() => controller.answerSummon(true)}
            className="rounded bg-lagoon px-2.5 py-1 font-medium text-on-accent hover:brightness-110"
          >
            Accept
          </button>
          <button
            type="button"
            onClick={() => controller.answerSummon(false)}
            className="rounded px-2 py-1 text-neutral-400 hover:text-neutral-100"
          >
            Ignore
          </button>
        </div>
      )}
      {toast && (
        <div
          key={toast.id}
          role="status"
          data-testid="toast"
          className="pointer-events-auto flex items-center gap-3 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm shadow-xl"
        >
          <span className="flex-1">{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                toast.action?.run();
                controller.dismissToast();
              }}
              className="font-medium text-sky-400 hover:text-sky-300"
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
