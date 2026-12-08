"use client";

import { Fragment, useMemo, useState, type DragEvent, type ReactNode } from "react";
import { baseName, parentPath, type AwarenessUser } from "@paircode/protocol";
import { buildTree, type TreeNode } from "@paircode/editor";
import type { WorkspaceController, WorkspaceState } from "@/lib/collab/workspace-controller";
import { PeopleDots } from "./avatar";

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
            if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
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
        className={`group flex items-center gap-1 py-0.5 pr-1 ${
          active ? "bg-sky-900/40 text-neutral-50" : "hover:bg-neutral-800/70"
        } ${dropTarget === node.path && node.isDir ? "outline outline-1 outline-sky-500" : ""}`}
        style={{ paddingLeft: 8 + depth * 12 }}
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
          <span className="w-3 shrink-0 text-neutral-500">
            {node.isDir ? (isOpen ? "▾" : "▸") : ""}
          </span>
          <span className={`truncate ${node.isDir ? "" : "font-mono"}`}>{node.name}</span>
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
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-neutral-800 px-3">
        <span className="text-xs font-semibold tracking-wide text-neutral-400 uppercase">
          Files
        </span>
        {!readOnly && (
          <span className="flex gap-1">
            <IconButton label="New file" onClick={() => startCreate("", false)}>
              +
            </IconButton>
            <IconButton label="New folder" onClick={() => startCreate("", true)}>
              ⊞
            </IconButton>
          </span>
        )}
      </div>
      <ul
        data-testid="file-tree"
        className={`min-h-0 flex-1 overflow-y-auto py-1 ${dropTarget === "" ? "bg-sky-950/30" : ""}`}
        {...dropProps("")}
      >
        {renderNodes(tree, 0, "")}
      </ul>
    </div>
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
      className="grid h-5 w-5 place-items-center rounded text-neutral-400 hover:bg-neutral-700 hover:text-neutral-100"
    >
      {props.children}
    </button>
  );
}
