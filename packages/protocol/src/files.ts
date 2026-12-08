import { LIMITS } from "./limits.js";

/**
 * The project document (`project:{projectId}`) holds one Y.Map named FILES_MAP:
 *   fileId -> FileEntry
 * Renames and moves change `path` only; the file's content document (`file:{fileId}`) is
 * untouched. Folders are entries too (isDir), so empty folders exist; a file whose parent
 * folder entry is missing (e.g. a concurrent move) still shows, under an implied folder.
 */
export const FILES_MAP = "files";

export type FileEntry = {
  path: string;
  isDir: boolean;
  createdBy: string;
  createdAt: number;
};

const MAX_SEGMENT = 255;
// Control characters, and characters that are invalid in file names on common systems.
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u001f\u007f\\:*?"<>|]/;

/**
 * Why a path is unacceptable, or null if it is fine. Shared by the UI (to explain) and the
 * sync server (to enforce: spec "no `..`, no absolute paths, max length").
 */
export function pathError(path: string): string | null {
  if (typeof path !== "string" || path.length === 0) return "Name can't be empty";
  if (path.length > LIMITS.maxPathLength) return `Path is longer than ${LIMITS.maxPathLength}`;
  if (path.startsWith("/")) return "Path must be relative";
  if (BAD_CHARS.test(path)) return 'Names can\'t contain \\ : * ? " < > | or control characters';
  for (const segment of path.split("/")) {
    if (segment === "") return "Path has an empty segment";
    if (segment === "." || segment === "..") return "Path can't contain . or ..";
    if (segment.length > MAX_SEGMENT) return `A name is longer than ${MAX_SEGMENT}`;
    if (segment !== segment.trim()) return "Names can't start or end with spaces";
  }
  return null;
}

/** Untrusted input (e.g. a project-doc update from a client) -> a FileEntry or null. */
export function parseFileEntry(value: unknown): FileEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.path !== "string" || pathError(v.path) !== null) return null;
  if (typeof v.isDir !== "boolean") return null;
  if (typeof v.createdBy !== "string" || v.createdBy.length > 64) return null;
  if (typeof v.createdAt !== "number" || !Number.isFinite(v.createdAt)) return null;
  const keys = Object.keys(v);
  if (keys.length !== 4) return null; // no smuggled extra fields
  return { path: v.path, isDir: v.isDir, createdBy: v.createdBy, createdAt: v.createdAt };
}

export function parentPath(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** True if `path` is `dir` itself or inside it. */
export function isWithin(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}
