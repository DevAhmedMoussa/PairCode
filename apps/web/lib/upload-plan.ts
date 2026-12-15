import { LIMITS, isWithin, parentPath, pathError, type FileEntry } from "@paircode/protocol";
import { inSkippedDir, readTextFile } from "./text-files";

/**
 * What of a set of files from the user's computer goes into the project, and where. Pure
 * (no DOM, no @paircode/editor) so it is unit-tested in Node.
 *
 *   - Everything lands inside `dir` ("" = project root), keeping its relative path.
 *   - A top-level name that is already taken is renamed ("app.py" → "app-2.py",
 *     "src/" → "src-2/"), so an upload never overwrites or merges into existing work.
 *   - Binary, non-UTF-8, over-1 MB and dependency-folder files are skipped, as for a
 *     GitHub import; so is anything that would push the project past its entry limit.
 */

export type UploadSource = { path: string; bytes: Uint8Array };
export type UploadSkip = { path: string; reason: string };
export type UploadPlan = {
  files: Array<{ path: string; text: string }>;
  /** Folders to create, parents first (only those that don't exist yet). */
  folders: string[];
  skipped: UploadSkip[];
};

export const UPLOAD_LIMITS = {
  /** More than this is almost certainly a mistake (a home folder, a dependency tree). */
  maxFiles: 1000,
  maxTotalBytes: 30 * 1024 * 1024,
} as const;

type Entries = ReadonlyArray<readonly [string, FileEntry]>;

function usedPaths(entries: Entries): Set<string> {
  const used = new Set<string>();
  for (const [, e] of entries) {
    for (let p = e.path; p; p = parentPath(p)) used.add(p);
  }
  return used;
}

function freeName(used: Set<string>, dir: string, name: string, isDir: boolean): string {
  const join = (n: string) => (dir ? `${dir}/${n}` : n);
  if (!used.has(join(name))) return name;
  const dot = isDir ? -1 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!used.has(join(candidate))) return candidate;
  }
}

/** Turns a browser-given relative path ("a\\b.ts", "/a//b.ts") into "a/b.ts". */
export function cleanRelativePath(raw: string): string {
  return raw.replace(/\\/g, "/").split("/").filter(Boolean).join("/");
}

export function planUpload(entries: Entries, dir: string, sources: UploadSource[]): UploadPlan {
  const plan: UploadPlan = { files: [], folders: [], skipped: [] };
  const used = usedPaths(entries);
  const existingFolders = new Set(entries.filter(([, e]) => e.isDir).map(([, e]) => e.path));
  const existingFiles = new Set(entries.filter(([, e]) => !e.isDir).map(([, e]) => e.path));
  // `dir` must be a folder (or the root), never inside a file.
  if (dir && [...existingFiles].some((f) => isWithin(dir, f))) {
    return { ...plan, skipped: sources.map((s) => ({ path: s.path, reason: "not a folder" })) };
  }
  const renamed = new Map<string, string>(); // top-level name → name used
  const newFolders = new Set<string>();
  let entryCount = entries.length;
  let totalBytes = 0;

  const sorted = [...sources]
    .map((s) => ({ ...s, path: cleanRelativePath(s.path) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  for (const source of sorted) {
    const original = source.path;
    if (!original) continue;
    if (inSkippedDir(parentPath(original))) {
      plan.skipped.push({ path: original, reason: "dependency or build folder" });
      continue;
    }
    if (plan.files.length >= UPLOAD_LIMITS.maxFiles) {
      plan.skipped.push({ path: original, reason: `over ${UPLOAD_LIMITS.maxFiles} files` });
      continue;
    }
    if (totalBytes + source.bytes.length > UPLOAD_LIMITS.maxTotalBytes) {
      plan.skipped.push({ path: original, reason: "upload larger than 30 MB" });
      continue;
    }
    const read = readTextFile(source.bytes);
    if ("reason" in read) {
      plan.skipped.push({ path: original, reason: read.reason });
      continue;
    }

    const [top = "", ...rest] = original.split("/");
    let name = renamed.get(top);
    if (name === undefined) {
      name = freeName(used, dir, top, rest.length > 0);
      renamed.set(top, name);
    }
    const relative = [name, ...rest].join("/");
    const path = dir ? `${dir}/${relative}` : relative;
    const invalid = pathError(path);
    if (invalid) {
      plan.skipped.push({ path: original, reason: `invalid path (${invalid})` });
      continue;
    }
    if (plan.files.some((f) => f.path === path || isWithin(path, f.path))) {
      plan.skipped.push({ path: original, reason: "a file has that name" });
      continue;
    }

    const parents: string[] = [];
    for (let p = parentPath(path); p && p !== dir; p = parentPath(p)) {
      if (!existingFolders.has(p) && !newFolders.has(p)) parents.unshift(p);
    }
    if (entryCount + parents.length + 1 > LIMITS.maxFilesPerProject) {
      plan.skipped.push({
        path: original,
        reason: `over the ${LIMITS.maxFilesPerProject}-entry project limit`,
      });
      continue;
    }
    for (const p of parents) {
      newFolders.add(p);
      plan.folders.push(p);
    }
    entryCount += parents.length + 1;
    totalBytes += source.bytes.length;
    plan.files.push({ path, text: read.text });
  }
  return plan;
}

/** "3 files added" / "12 files added, 2 skipped (binary: logo.png, …)". */
export function describeUpload(added: number, skipped: UploadSkip[]): string {
  const files = `${added} file${added === 1 ? "" : "s"}`;
  if (skipped.length === 0) return `${files} added`;
  const sample = skipped
    .slice(0, 3)
    .map((s) => `${s.path.split("/").pop()}: ${s.reason}`)
    .join("; ");
  const more = skipped.length > 3 ? `; +${skipped.length - 3} more` : "";
  return `${files} added, ${skipped.length} skipped (${sample}${more})`;
}
