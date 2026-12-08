"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Role } from "@paircode/protocol";
import { setupMonaco } from "@/lib/monaco/setup";
import { WorkspaceController, type WorkspaceState } from "@/lib/collab/workspace-controller";
import { DiffView } from "./diff-view";
import { FileTree } from "./file-tree";
import { Notices } from "./notices";
import { PresenceBar } from "./presence-bar";
import { PanelButtons, ReviewPanel, useReview } from "./review-panel";
import { TabsBar } from "./tabs-bar";

const noSubscribe = () => () => {};

function useWorkspace(c: WorkspaceController | null): WorkspaceState | null {
  return useSyncExternalStore(
    c ? c.subscribe : noSubscribe,
    () => (c ? c.getState() : null),
    () => null,
  );
}

/** Side panels (comments, history, chat) and the diff view, once the controller exists. */
function Review(props: {
  controller: WorkspaceController;
  state: WorkspaceState;
  role: Role;
  slot: "buttons" | "panel" | "diff";
}) {
  const { controller, state, role, slot } = props;
  const review = useReview(controller.review);
  const readOnly = role === "VIEWER";
  const path = controller.pathOf(review.fileId);
  if (slot === "buttons") {
    return (
      <>
        <PanelButtons review={controller.review} state={review} />
        <a
          href={`/api/projects/${controller.projectId}/export`}
          download
          title="Download the project as a zip (saved state)"
          className="shrink-0 rounded-md border border-neutral-700 px-2.5 py-1 hover:border-neutral-500"
        >
          Export
        </a>
      </>
    );
  }
  if (slot === "diff") {
    return review.diff && path ? (
      <DiffView controller={controller} diff={review.diff} path={path} readOnly={readOnly} />
    ) : null;
  }
  return (
    <ReviewPanel
      review={controller.review}
      state={review}
      readOnly={readOnly}
      selfUserId={state.selfUserId}
      isOwner={role === "OWNER"}
      filePath={path}
    />
  );
}

/** The project page: file tree, tabs, editor, presence and follow mode. */
export default function Workspace(props: { projectId: string; role: Role }) {
  const { projectId, role } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<WorkspaceController | null>(null);
  const state = useWorkspace(controller);
  const readOnly = role === "VIEWER";

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const c = new WorkspaceController(projectId, readOnly, setupMonaco(), container);
    setController(c);
    void c.start();
    // Exposed for manual and automated (Playwright) checks.
    (window as unknown as { __paircode?: unknown }).__paircode = c;
    return () => {
      c.destroy();
      setController(null);
    };
  }, [projectId, readOnly]);

  return (
    <div className="flex h-full bg-[#1e1e1e] text-neutral-200">
      <aside className="flex w-64 shrink-0 flex-col border-r border-neutral-800 bg-[#181818]">
        {controller && state && (
          <FileTree controller={controller} state={state} readOnly={readOnly} />
        )}
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        {controller && state && (
          <>
            <PresenceBar controller={controller} state={state} readOnly={readOnly}>
              <Review controller={controller} state={state} role={role} slot="buttons" />
            </PresenceBar>
            {state.blocked && (
              <div className="bg-red-950 px-4 py-2 text-sm text-red-200" role="alert">
                {state.blocked} Reload to retry.
              </div>
            )}
            <TabsBar controller={controller} state={state} />
          </>
        )}
        <div className="relative min-h-0 flex-1">
          <div ref={containerRef} className="absolute inset-0" data-testid="editor" />
          {controller && state && (
            <Review controller={controller} state={state} role={role} slot="diff" />
          )}
          {state && state.tabs.length === 0 && (
            <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-neutral-500">
              {state.entries.length === 0 ? "Loading…" : "Open a file from the tree"}
            </p>
          )}
        </div>
      </main>
      {controller && state && (
        <Review controller={controller} state={state} role={role} slot="panel" />
      )}
      {controller && state && <Notices controller={controller} state={state} />}
    </div>
  );
}
