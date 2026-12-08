import {
  baseName,
  isWithin,
  parentPath,
  parseFileEntry,
  pathError,
  type FileEntry,
} from "@paircode/protocol";

/**
 * Pure file-tree logic over the project document's `files` map (fileId -> FileEntry).
 * No Yjs or DOM here, so it is easy to test; the UI applies the planned changes to the
 * Y.Map in one transaction.
 */

export type TreeNode = {
  /** Present for real entries; implied folders (parent missing) have no id. */
  id: string | null;
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
  /** Another entry has the same path (two people created it at once). */
  duplicate: boolean;
};

export type Entries = ReadonlyArray<readonly [string, FileEntry]>;

/** Reads the raw map values, skipping anything malformed (the map is shared state). */
export function readEntries(map: Iterable<[string, unknown]>): Array<[string, FileEntry]> {
  const out: Array<[string, FileEntry]> = [];
  for (const [id, value] of map) {
    const entry = parseFileEntry(value);
    if (entry) out.push([id, entry]);
  }
  return out;
}

function compareNodes(a: TreeNode, b: TreeNode): number {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  return (
    a.name.localeCompare(b.name, undefined, { numeric: true }) ||
    (a.id ?? "").localeCompare(b.id ?? "")
  );
}

/**
 * Builds the nested tree. Folders are entries too, but a file whose folder entry is missing
 * (say someone moved the folder while another person created a file in it) still appears,
 * under an implied folder, so nothing ever becomes invisible.
 */
export function buildTree(entries: Entries): TreeNode[] {
  const root: TreeNode = {
    id: null,
    name: "",
    path: "",
    isDir: true,
    children: [],
    duplicate: false,
  };
  const dirs = new Map<string, TreeNode>([["", root]]);
  const pathCount = new Map<string, number>();
  for (const [, e] of entries) pathCount.set(e.path, (pathCount.get(e.path) ?? 0) + 1);

  const ensureDir = (path: string): TreeNode => {
    const existing = dirs.get(path);
    if (existing) return existing;
    const node: TreeNode = {
      id: null,
      name: baseName(path),
      path,
      isDir: true,
      children: [],
      duplicate: false,
    };
    dirs.set(path, node);
    ensureDir(parentPath(path)).children.push(node);
    return node;
  };

  // Folders first, so a folder entry claims its path before any implied one is made.
  const sorted = [...entries].sort((a, b) => Number(b[1].isDir) - Number(a[1].isDir));
  for (const [id, e] of sorted) {
    const duplicate = (pathCount.get(e.path) ?? 0) > 1;
    if (e.isDir) {
      const existing = dirs.get(e.path);
      if (existing && existing.id === null) {
        existing.id = id;
        continue;
      }
      if (!existing) {
        const node = ensureDir(e.path);
        node.id = id;
        node.duplicate = duplicate;
        continue;
      }
      // A second folder entry with the same path: its children merge into the first.
      continue;
    }
    ensureDir(parentPath(e.path)).children.push({
      id,
      name: baseName(e.path),
      path: e.path,
      isDir: false,
      children: [],
      duplicate,
    });
  }

  const sortAll = (node: TreeNode) => {
    node.children.sort(compareNodes);
    node.children.forEach(sortAll);
  };
  sortAll(root);
  return root.children;
}

/** Every path in use (files and folders, real and implied). */
export function usedPaths(entries: Entries): Set<string> {
  const used = new Set<string>();
  for (const [, e] of entries) {
    let p = e.path;
    while (p) {
      used.add(p);
      p = parentPath(p);
    }
  }
  return used;
}

/** Why a new or renamed path can't be used, or null. */
export function newPathError(entries: Entries, path: string, ignoreId?: string): string | null {
  const invalid = pathError(path);
  if (invalid) return invalid;
  for (const [id, e] of entries) {
    if (id !== ignoreId && e.path === path) return `"${path}" already exists`;
  }
  // A file can't sit where a folder of that name exists (or vice versa, as a parent).
  for (const [id, e] of entries) {
    if (id === ignoreId) continue;
    if (!e.isDir && isWithin(path, e.path) && path !== e.path) {
      return `"${e.path}" is a file, not a folder`;
    }
  }
  return null;
}

/** Changes to apply for renaming/moving entry `id` to `newPath` (folders move their contents). */
export function planMove(
  entries: Entries,
  id: string,
  newPath: string,
): Array<[string, FileEntry]> | { error: string } {
  const target = entries.find(([eid]) => eid === id)?.[1];
  if (!target) return { error: "That file no longer exists" };
  if (newPath === target.path) return [];
  if (target.isDir && isWithin(newPath, target.path)) {
    return { error: "A folder can't be moved into itself" };
  }
  const moving = new Set(
    target.isDir
      ? entries.filter(([, e]) => isWithin(e.path, target.path)).map(([eid]) => eid)
      : [id],
  );
  const others = entries.filter(([eid]) => !moving.has(eid));
  const conflict = newPathError(others, newPath);
  if (conflict) return { error: conflict };

  const changes: Array<[string, FileEntry]> = [];
  for (const [eid, e] of entries) {
    if (!moving.has(eid)) continue;
    const path = newPath + e.path.slice(target.path.length);
    const invalid = pathError(path);
    if (invalid) return { error: invalid };
    changes.push([eid, { ...e, path }]);
  }
  return changes;
}

/** Ids to delete for entry `id` (a folder takes its contents with it). */
export function planDelete(entries: Entries, id: string): string[] {
  const target = entries.find(([eid]) => eid === id)?.[1];
  if (!target) return [];
  if (!target.isDir) return [id];
  return entries.filter(([, e]) => isWithin(e.path, target.path)).map(([eid]) => eid);
}

/** A free name like "untitled-2.ts" in `dir`. */
export function freePath(entries: Entries, dir: string, name: string): string {
  const used = usedPaths(entries);
  const join = (n: string) => (dir ? `${dir}/${n}` : n);
  if (!used.has(join(name))) return join(name);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const candidate = join(`${stem}-${i}${ext}`);
    if (!used.has(candidate)) return candidate;
  }
}
