"use client";

import { Fragment } from "react";
import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { FileIcon, FolderIcon } from "./file-icon";

/** Where the open file lives: folder › folder › file. */
export function Breadcrumb(props: { controller: WorkspaceController; state: WorkspaceState }) {
  const path = props.state.activeId ? props.controller.pathOf(props.state.activeId) : null;
  if (!path) return null;
  const parts = path.split("/");
  return (
    <nav
      aria-label="File path"
      data-testid="breadcrumb"
      className="flex h-8 shrink-0 items-center gap-1.5 overflow-hidden border-b border-white/[0.04] px-4 text-xs whitespace-nowrap text-neutral-500"
    >
      {parts.map((part, i) => {
        const last = i === parts.length - 1;
        return (
          <Fragment key={i}>
            {i > 0 && (
              <span aria-hidden className="text-neutral-600">
                ›
              </span>
            )}
            <span className={`flex items-center gap-1.5 ${last ? "text-neutral-200" : ""}`}>
              {last ? <FileIcon path={part} /> : <FolderIcon />}
              {part}
            </span>
          </Fragment>
        );
      })}
    </nav>
  );
}
