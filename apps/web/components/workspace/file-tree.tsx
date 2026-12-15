"use client";

import { Fragment, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { baseName, parentPath, type AwarenessUser } from "@paircode/protocol";
import { buildTree, type TreeNode } from "@paircode/editor";
import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { dragHasFiles, readDropped, readPicked, type ReadResult } from "@/lib/upload-read";
import { PeopleDots } from "./avatar";
import { FileIcon, FolderIcon } from "./file-icon";
import { Icon } from "./icons";

type Editing =
  | { kind: "create"; dir: string; isDir: boolean; value: string; error: string | null }
  | { kind: "rename"; id: string; value: string; error: string | null };

const DRAG_TYPE = "application/x-paircode-entry";

/**
 * The project's files, live: every change made here goes into the shared project document,
 * so it appears for everyone at once. File names are rendered as text (React escapes them).
 */
export function FileTree(props: {
  controller: WorkspaceController;
  state: WorkspaceState;
  readOnly: boolean;
}) {
  const { controller, state, readOnly } = props;
  const tree = useMemo(() => buildTree(state.entries), [state.entries]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [uploadMenu, setUploadMenu] = useState(false);
  const filesInput = useRef<HTMLInputElement>(null);

  const upload = async (dir: string, read: Promise<ReadResult>) => {
    if (dir) setCollapsed((c) => new Set([...c].filter((p) => p !== dir)));
    const { sources, skipped } = await read;
    await controller.upload(dir, sources, skipped);
  };

  // Who is in which file (spec: presence shows "which file each person has open").
  const peopleIn = useMemo(() => {
    const map = new Map<string, AwarenessUser[]>();
    for (const p of state.people) {
      if (p.user.id === state.selfUserId || !p.activeFileId) continue;
      map.set(p.activeFileId, [...(map.get(p.activeFileId) ?? []), p.user]);
    }
    return map;
  }, [state.people, state.selfUserId]);

  const startCreate = (dir: string, isDir: boolean) => {
    if (dir) setCollapsed((c) => new Set([...c].filter((p) => p !== dir)));
    setEditing({
      kind: "create",
      dir,
      isDir,
      value: controller.suggestName(dir, isDir),
      error: null,
    });
  };

  const commit = async () => {
    if (!editing) return;
    const value = editing.value.trim();
    if (editing.kind === "create") {
      const error = await controller.create(editing.dir, value, editing.isDir);
      if (error) setEditing({ ...editing, error });
      else setEditing(null);
    } else {
      const current = controller.pathOf(editing.id);
      const entry = state.entries.find(([id]) => id === editing.id)?.[1];
      const path = entry
        ? parentPath(entry.path)
          ? `${parentPath(entry.path)}/${value}`
          : value
        : value;
      const error = current === path ? null : controller.move(editing.id, path);
      if (error) setEditing({ ...editing, error });
      else setEditing(null);
    }
  };

  const onDrop = (event: DragEvent, dir: string) => {
    event.preventDefault();
    setDropTarget(null);
    if (dragHasFiles(event.dataTransfer)) {
      void upload(dir, readDropped(event.dataTransfer));
      return;
    }
    const id = event.dataTransfer.getData(DRAG_TYPE);
    const entry = state.entries.find(([eid]) => eid === id)?.[1];
    if (!entry || parentPath(entry.path) === dir) return;
    const name = baseName(entry.path);
    const error = controller.move(id, dir ? `${dir}/${name}` : name);
    if (error) controller.showToast(error);
  };

  const dropProps = (dir: string) =>
    readOnly
      ? {}
      : {
          onDragOver: (e: DragEvent) => {
            const types = e.dataTransfer.types;
            if (!types.includes(DRAG_TYPE) && !dragHasFiles(e.dataTransfer)) return;
            e.preventDefault();
            e.stopPropagation();
            setDropTarget(dir);
          },
          onDragLeave: () => setDropTarget((t) => (t === dir ? null : t)),
          onDrop: (e: DragEvent) => {
            e.stopPropagation();
            onDrop(e, dir);
          },
        };

  const input = (depth: number) =>
    editing && (
      <li style={{ paddingLeft: 8 + depth * 12 }} className="pr-2 py-0.5">
        <input
          autoFocus
          aria-label={editing.kind === "create" ? "New name" : "Rename"}
          value={editing.value}
          onChange={(e) => setEditing({ ...editing, value: e.target.value, error: null })}
          onFocus={(e) => {
            const dot = e.target.value.lastIndexOf(".");
            e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void commit();
            if (e.key === "Escape") setEditing(null);
          }}
          onBlur={() => setEditing(null)}
          className="w-full rounded border border-sky-600 bg-neutral-900 px-1.5 py-0.5 font-mono text-xs outline-none"
        />
        {editing.error && <p className="mt-1 text-[11px] text-red-400">{editing.error}</p>}
      </li>
    );

  const renderNodes = (nodes: TreeNode[], depth: number, dir: string): ReactNode => (
    <>
      {editing?.kind === "create" && editing.dir === dir && input(depth)}
      {nodes.map((node) => renderNode(node, depth))}
    </>
  );

  const renderNode = (node: TreeNode, depth: number): ReactNode => {
    const key = node.id ?? `implied:${node.path}`;
    if (editing?.kind === "rename" && editing.id === node.id) {
      return <Fragment key={key}>{input(depth)}</Fragment>;
    }
    const isOpen = node.isDir && !collapsed.has(node.path);
    const active = !node.isDir && node.id === state.activeId;
    const here = node.id ? (peopleIn.get(node.id) ?? []) : [];
    const row = (
      <div
        className={`group relative mx-1.5 flex h-7 items-center gap-1 rounded-md pr-1 transition-colors ${
          active
            ? "bg-hl/[0.07] text-neutral-50 before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:rounded-full before:bg-sky-400"
            : "text-neutral-300 hover:bg-hl/[0.04]"
        } ${dropTarget === node.path && node.isDir ? "bg-sky-950/60 ring-1 ring-sky-500/60" : ""}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        draggable={!readOnly && node.id !== null}
        onDragStart={(e) => {
          if (node.id) e.dataTransfer.setData(DRAG_TYPE, node.id);
        }}
        {...(node.isDir ? dropProps(node.path) : {})}
      >
        <button
          type="button"
          data-testid="tree-item"
          data-path={node.path}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={() => {
            if (node.isDir) {
              setCollapsed((c) => {
                const next = new Set(c);
                if (next.has(node.path)) next.delete(node.path);
                else next.add(node.path);
                return next;
              });
            } else if (node.id) {
              controller.activate(node.id);
            }
          }}
        >
          <span
            aria-hidden
            className={`w-3 shrink-0 text-[10px] text-neutral-500 transition-transform ${isOpen ? "rotate-90" : ""}`}
          >
            {node.isDir ? "▶" : ""}
          </span>
          {node.isDir ? <FolderIcon open={isOpen} /> : <FileIcon path={node.path} />}
          <span className={`truncate ${node.isDir ? "font-medium" : ""}`}>{node.name}</span>
          {node.duplicate && (
            <span className="text-[10px] text-amber-400" title="Two entries have this path">
              (dup)
            </span>
          )}
        </button>
        <PeopleDots users={here} />
        {!readOnly && node.id && (
          <span className="flex shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
            {node.isDir && (
              <IconButton
                label={`New file in ${node.name}`}
                onClick={() => startCreate(node.path, false)}
              >
                +
              </IconButton>
            )}
            <IconButton
              label={`Rename ${node.name}`}
              onClick={() =>
                node.id &&
                setEditing({ kind: "rename", id: node.id, value: node.name, error: null })
              }
            >
              ✎
            </IconButton>
            <IconButton
              label={`Delete ${node.name}`}
              onClick={() => {
                const what = node.isDir
                  ? `the folder "${node.path}" and everything in it`
                  : `"${node.path}"`;
                if (node.id && window.confirm(`Delete ${what}?`)) controller.remove(node.id);
              }}
            >
              ×
            </IconButton>
          </span>
        )}
      </div>
    );
    return (
      <li key={key}>
        {row}
        {node.isDir && isOpen && <ul>{renderNodes(node.children, depth + 1, node.path)}</ul>}
      </li>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-hl/[0.06] px-3">
        <span className="flex items-center gap-2 text-[13px] font-semibold text-neutral-100">
          <span className="grid h-5 w-5 place-items-center rounded-md bg-sky-400/15 text-sky-400">
            <Icon name="files" size={12} />
          </span>
          Explorer
        </span>
        {!readOnly && (
          <span className="relative flex gap-1">
            <IconButton label="New file" onClick={() => startCreate("", false)}>
              <Icon name="plus" size={14} />
            </IconButton>
            <IconButton label="New folder" onClick={() => startCreate("", true)}>
              <Icon name="folderPlus" size={14} />
            </IconButton>
            <IconButton
              label="Upload from your computer"
              onClick={() => setUploadMenu((open) => !open)}
            >
              <UploadIcon />
            </IconButton>
            {uploadMenu && (
              <div
                role="menu"
                className="absolute top-8 right-0 z-20 w-48 rounded-xl border border-hl/10 bg-neutral-900/90 p-1 text-xs shadow-2xl shadow-black/60 backdrop-blur-xl"
                onMouseLeave={() => setUploadMenu(false)}
              >
                <MenuItem
                  onClick={() => {
                    setUploadMenu(false);
                    filesInput.current?.click();
                  }}
                >
                  Upload files…
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setUploadMenu(false);
                    document.getElementById(folderInputId)?.click();
                  }}
                >
                  Upload a folder…
                </MenuItem>
                <p className="px-2.5 pt-1 pb-1.5 text-[11px] leading-4 text-neutral-500">
                  or drop them on the file list
                </p>
              </div>
            )}
            <input
              ref={filesInput}
              type="file"
              multiple
              hidden
              data-testid="upload-files"
              onChange={(e) => {
                const list = e.target.files;
                if (list?.length) void upload("", readPicked(list));
                e.target.value = "";
              }}
            />
            <input
              id={folderInputId}
              // React has no prop for it: the attribute that makes this a folder picker.
              ref={(el) => el?.setAttribute("webkitdirectory", "")}
              type="file"
              hidden
              data-testid="upload-folder"
              onChange={(e) => {
                const list = e.target.files;
                if (list?.length) void upload("", readPicked(list));
                e.target.value = "";
              }}
            />
          </span>
        )}
      </div>
      {state.uploading && (
        <div
          className="border-b border-neutral-800 px-3 py-2 text-xs text-neutral-400"
          role="status"
        >
          {state.uploading.label} {state.uploading.done} / {state.uploading.total}…
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-neutral-800">
            <div
              className="h-full rounded-full bg-lagoon transition-[width]"
              style={{ width: `${(100 * state.uploading.done) / state.uploading.total}%` }}
            />
          </div>
        </div>
      )}
      <ul
        data-testid="file-tree"
        className={`min-h-0 flex-1 overflow-y-auto py-1.5 text-[13px] ${dropTarget === "" ? "bg-sky-950/30" : ""}`}
        {...dropProps("")}
      >
        {renderNodes(tree, 0, "")}
        {!readOnly && state.entries.length > 0 && state.entries.length < 12 && (
          <li className="pointer-events-none mx-2.5 mt-3 flex items-center justify-center gap-2 rounded-xl border border-dashed border-hl/[0.1] py-4 text-xs text-neutral-500">
            <UploadIcon />
            Drop files or folders to import
          </li>
        )}
      </ul>
    </div>
  );
}

const folderInputId = "paircode-upload-folder";

function MenuItem(props: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={props.onClick}
      className="block w-full rounded-md px-2.5 py-1.5 text-left text-neutral-200 hover:bg-sky-500 hover:text-night"
    >
      {props.children}
    </button>
  );
}

function UploadIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 10.5V2.5M4.75 5.5 8 2.25l3.25 3.25M2.75 10.5v2a1.25 1.25 0 0 0 1.25 1.25h8a1.25 1.25 0 0 0 1.25-1.25v-2" />
    </svg>
  );
}

function IconButton(props: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      onMouseDown={(e) => e.preventDefault()} // keep an open name input from blurring first
      onClick={props.onClick}
      className="grid h-6 w-6 place-items-center rounded-md text-neutral-400 transition-colors hover:bg-hl/[0.07] hover:text-neutral-100"
    >
      {props.children}
    </button>
  );
}
