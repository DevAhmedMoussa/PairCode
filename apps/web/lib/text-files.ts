import { LIMITS } from "@paircode/protocol";

/**
 * Which incoming files can become project files. Shared by the GitHub import (server) and
 * uploads from the user's computer (browser), so both accept exactly the same things.
 * Pure: no Node or DOM APIs.
 */

/** Directories never imported: VCS metadata and dependency folders. */
export const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  ".venv",
  "vendor",
  "__pycache__",
]);

/** Half the document limit: room to keep editing after import. */
export const MAX_IMPORTED_FILE_BYTES = LIMITS.maxDocumentBytes / 2;

export function inSkippedDir(path: string): boolean {
  return path.split("/").some((segment) => SKIPPED_DIRS.has(segment));
}

/** The file as LF-only text, or why it can't be a project file. */
export function readTextFile(bytes: Uint8Array): { text: string } | { reason: string } {
  if (bytes.length > MAX_IMPORTED_FILE_BYTES) return { reason: "larger than 1 MB" };
  if (bytes.subarray(0, 8192).includes(0)) return { reason: "binary" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { reason: "not UTF-8 text" };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // byte-order mark
  // Monaco models are LF-only (Yjs offsets assume it): normalise line endings once here.
  return { text: text.replace(/\r\n?/g, "\n") };
}
