import { MAX_IMPORTED_FILE_BYTES, SKIPPED_DIRS } from "./text-files";
import {
  UPLOAD_LIMITS,
  cleanRelativePath,
  type UploadSkip,
  type UploadSource,
} from "./upload-plan";

/**
 * Browser only: turns what the user picked (file input) or dropped (drag and drop from the
 * desktop) into upload sources. Oversized files are reported without being read, and
 * dependency folders are not even walked, so dropping a whole project stays quick.
 */

export type ReadResult = { sources: UploadSource[]; skipped: UploadSkip[] };

/** Stop walking well past the upload limit: the planner reports the rest. */
const MAX_WALK = UPLOAD_LIMITS.maxFiles + 200;

async function readFiles(files: Array<{ file: File; path: string }>): Promise<ReadResult> {
  const result: ReadResult = { sources: [], skipped: [] };
  for (const { file, path } of files) {
    if (file.size > MAX_IMPORTED_FILE_BYTES) {
      result.skipped.push({ path, reason: "larger than 1 MB" });
      continue;
    }
    result.sources.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return result;
}

/** From `<input type="file" multiple>` or `<input webkitdirectory>`. */
export function readPicked(list: FileList): Promise<ReadResult> {
  const files = [...list]
    .map((file) => ({ file, path: cleanRelativePath(file.webkitRelativePath || file.name) }))
    .filter(
      ({ path }) =>
        !path
          .split("/")
          .slice(0, -1)
          .some((s) => SKIPPED_DIRS.has(s)),
    )
    .slice(0, MAX_WALK);
  return readFiles(files);
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

async function walk(
  entry: FileSystemEntry,
  prefix: string,
  out: Array<{ file: File; path: string }>,
): Promise<void> {
  if (out.length >= MAX_WALK) return;
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    out.push({ file: await fileOf(entry as FileSystemFileEntry), path });
    return;
  }
  if (!entry.isDirectory || SKIPPED_DIRS.has(entry.name)) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries returns at most ~100 entries per call: keep asking until it's empty.
  for (;;) {
    const batch = await readBatch(reader);
    if (batch.length === 0) break;
    for (const child of batch) await walk(child, path, out);
  }
}

/** True when a drag carries files from the user's computer (not a tree row). */
export function dragHasFiles(dt: DataTransfer): boolean {
  return dt.types.includes("Files");
}

/** From a drop event: files and whole folders. */
export async function readDropped(dt: DataTransfer): Promise<ReadResult> {
  // Entries must be taken synchronously, before the first await (the list empties after).
  const entries = [...dt.items]
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry())
    .filter((e): e is FileSystemEntry => e !== null);
  const files: Array<{ file: File; path: string }> = [];
  if (entries.length === 0) {
    for (const file of dt.files) files.push({ file, path: file.name });
  }
  for (const entry of entries) await walk(entry, "", files);
  return readFiles(files);
}
