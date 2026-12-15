import * as Y from "yjs";
import { unzipSync, zipSync, type Zippable } from "fflate";
import type { PrismaClient } from "@paircode/db";
import {
  FILES_MAP,
  LIMITS,
  fileRoom,
  parentPath,
  parseFileEntry,
  pathError,
  projectRoom,
  type FileEntry,
} from "@paircode/protocol";
import { loadStoredDoc, textOf } from "./documents";
import { HttpError, newFileId, requireMember } from "./projects";
import { inSkippedDir, readTextFile } from "../text-files";

/**
 * Phase 5: import a public GitHub repository as a new project, and export a project as a
 * zip. Both work on Postgres, never on a live document:
 *   - import only ever creates a *new* project. Writing rows into a document that a sync
 *     server holds in memory could be discarded at its next compaction;
 *   - export reads what has been saved (it can miss the last ≤ 500 ms of typing).
 */

export const IMPORT_LIMITS = {
  maxDownloadBytes: 30 * 1024 * 1024,
  timeoutMs: 20_000,
  maxReportedSkips: 50,
} as const;

export type GithubSource = { owner: string; repo: string; ref: string | null };

/**
 * Only https://github.com/{owner}/{repo}[.git][/tree/{ref}] is accepted, so the server can
 * never be pointed at another host (SSRF). The download URL is built from the parts.
 */
export function parseGithubUrl(input: string): GithubSource | null {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/tree\/([A-Za-z0-9._/-]{1,200}))?\/?$/.exec(
      input.trim(),
    );
  if (!match) return null;
  const [, owner, repo, ref] = match;
  if (!owner || !repo || repo === "." || repo === "..") return null;
  if (ref && (ref.includes("..") || ref.startsWith("/") || ref.endsWith("/"))) return null;
  return { owner, repo, ref: ref ?? null };
}

export type Skipped = { path: string; reason: string };
type ImportedFile = { path: string; text: string };

/**
 * Decides what of an archive becomes project files, and which folders they need. Pure, so
 * it's tested without network. Folders count toward the project's entry limit, as they do
 * in the sync server's tree guard.
 */
export function selectFiles(archive: Record<string, Uint8Array>): {
  files: ImportedFile[];
  folders: string[];
  skipped: Skipped[];
} {
  const files: ImportedFile[] = [];
  const folders = new Set<string>();
  const skipped: Skipped[] = [];
  const names = Object.keys(archive).sort();
  for (const name of names) {
    if (name.endsWith("/")) continue; // directory entry
    // GitHub archives put everything under "{repo}-{ref}/".
    const path = name.split("/").slice(1).join("/");
    if (!path) continue;
    if (inSkippedDir(path)) continue;
    const bytes = archive[name];
    if (!bytes) continue;
    const problem = pathError(path);
    if (problem) {
      skipped.push({ path, reason: `invalid path (${problem})` });
      continue;
    }
    const read = readTextFile(bytes);
    if ("reason" in read) {
      skipped.push({ path, reason: read.reason });
      continue;
    }
    const newFolders: string[] = [];
    for (let p = parentPath(path); p && !folders.has(p); p = parentPath(p)) newFolders.push(p);
    if (files.length + folders.size + newFolders.length + 1 > LIMITS.maxFilesPerProject) {
      skipped.push({ path, reason: `over the ${LIMITS.maxFilesPerProject}-entry limit` });
      continue;
    }
    newFolders.forEach((f) => folders.add(f));
    files.push({ path, text: read.text });
  }
  return { files, folders: [...folders].sort(), skipped };
}

async function download(source: GithubSource, fetchImpl: typeof fetch): Promise<Uint8Array> {
  const ref = source.ref ?? "HEAD";
  const url = `https://codeload.github.com/${source.owner}/${source.repo}/zip/${ref.split("/").map(encodeURIComponent).join("/")}`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      signal: AbortSignal.timeout(IMPORT_LIMITS.timeoutMs),
      redirect: "follow",
    });
  } catch {
    throw new HttpError(502, "GitHub didn't answer in time");
  }
  if (res.status === 404)
    throw new HttpError(404, "Repository or branch not found (is it public?)");
  if (!res.ok || !res.body) throw new HttpError(502, `GitHub answered ${res.status}`);
  return readLimited(res, IMPORT_LIMITS.maxDownloadBytes, "Repository is larger than 30 MB");
}

/** Reads a response body, refusing (413) past `max` bytes. */
export async function readLimited(
  res: Response,
  max: number,
  tooLarge: string,
): Promise<Uint8Array> {
  if (!res.body) throw new HttpError(502, "Empty response from GitHub");
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > max) throw new HttpError(413, tooLarge);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new HttpError(413, tooLarge);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Creates a project from a public GitHub repository. Everything (project, owner
 * membership, tree, documents, initial text) is written in one transaction, exactly like a
 * new project, so a failed import leaves nothing behind.
 */
export async function importFromGithub(
  db: PrismaClient,
  userId: string,
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ projectId: string; imported: number; skipped: Skipped[]; skippedCount: number }> {
  const source = parseGithubUrl(url);
  if (!source) throw new HttpError(400, "Use a link like https://github.com/owner/repo");
  const zip = await download(source, fetchImpl);
  let archive: Record<string, Uint8Array>;
  try {
    archive = unzipSync(zip);
  } catch {
    throw new HttpError(502, "GitHub sent something that isn't a zip archive");
  }
  const { files, folders, skipped } = selectFiles(archive);
  if (files.length === 0) throw new HttpError(422, "No text files to import");

  const now = Date.now();
  const tree = new Y.Doc();
  const map = tree.getMap<FileEntry>(FILES_MAP);
  const fileRows: Array<{ fileId: string; text: string }> = [];
  tree.transact(() => {
    // Real folder entries (not just implied ones), so folders can be renamed and deleted.
    for (const folder of folders) {
      map.set(newFileId(), { path: folder, isDir: true, createdBy: userId, createdAt: now });
    }
    for (const file of files) {
      const fileId = newFileId();
      map.set(fileId, { path: file.path, isDir: false, createdBy: userId, createdAt: now });
      fileRows.push({ fileId, text: file.text });
    }
  });

  const projectId = await db.$transaction(
    async (tx) => {
      const project = await tx.project.create({
        data: {
          name: `${source.repo}${source.ref ? ` (${source.ref})` : ""}`.slice(0, 80),
          ownerId: userId,
          members: { create: { userId, role: "OWNER" } },
        },
        select: { id: true },
      });
      await tx.document.createMany({
        data: [
          { name: projectRoom(project.id), kind: "PROJECT" as const, projectId: project.id },
          ...fileRows.map((f) => ({
            name: fileRoom(f.fileId),
            kind: "FILE" as const,
            projectId: project.id,
          })),
        ],
      });
      const updates = [
        { docName: projectRoom(project.id), update: Buffer.from(Y.encodeStateAsUpdate(tree)) },
        ...fileRows.map((f) => {
          const doc = new Y.Doc();
          doc.getText("content").insert(0, f.text);
          return { docName: fileRoom(f.fileId), update: Buffer.from(Y.encodeStateAsUpdate(doc)) };
        }),
      ];
      for (let i = 0; i < updates.length; i += 200) {
        await tx.docUpdate.createMany({ data: updates.slice(i, i + 200) });
      }
      return project.id;
    },
    { timeout: 60_000 },
  );

  return {
    projectId,
    imported: files.length,
    skipped: skipped.slice(0, IMPORT_LIMITS.maxReportedSkips),
    skippedCount: skipped.length,
  };
}

/**
 * The project's saved files: every file's text at its path, plus folders. If two entries
 * share a path (a race the tree allows; see ADR 0004), the later one is renamed
 * "name (2).ext" rather than overwritten. Used by the zip export and GitHub pushes.
 */
export async function readProjectFiles(
  db: PrismaClient,
  projectId: string,
): Promise<{ files: Array<{ path: string; text: string }>; folders: string[] }> {
  const { doc } = await loadStoredDoc(db, projectRoom(projectId));
  const entries: Array<[string, FileEntry]> = [];
  for (const [id, value] of doc.getMap(FILES_MAP).entries()) {
    const entry = parseFileEntry(value);
    if (entry) entries.push([id, entry]);
  }
  entries.sort((a, b) => a[1].createdAt - b[1].createdAt || a[0].localeCompare(b[0]));

  const used = new Set<string>();
  const unique = (path: string): string => {
    if (!used.has(path)) return path;
    const dot = path.lastIndexOf(".");
    const slash = path.lastIndexOf("/");
    const [stem, ext] = dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ""];
    for (let n = 2; ; n++) if (!used.has(`${stem} (${n})${ext}`)) return `${stem} (${n})${ext}`;
  };
  // The tree is written by clients: only read documents that really belong to this
  // project (an editor could add another project's file id to their own tree).
  const owned = new Set(
    (
      await db.document.findMany({
        where: { projectId, kind: "FILE", name: { in: entries.map(([id]) => fileRoom(id)) } },
        select: { name: true },
      })
    ).map((d) => d.name),
  );
  const files: Array<{ path: string; text: string }> = [];
  const folders: string[] = [];
  for (const [id, entry] of entries) {
    if (entry.isDir) {
      folders.push(entry.path);
      continue;
    }
    if (!owned.has(fileRoom(id))) continue;
    const path = unique(entry.path);
    used.add(path);
    const { doc: file } = await loadStoredDoc(db, fileRoom(id));
    files.push({ path, text: textOf(file) });
  }
  return { files, folders };
}

/** The project as a zip (saved state: it can miss the last ≤ 500 ms of typing). */
export async function exportProject(
  db: PrismaClient,
  projectId: string,
  userId: string,
): Promise<{ filename: string; zip: Uint8Array }> {
  await requireMember(db, projectId, userId);
  const project = await db.project.findUnique({ where: { id: projectId }, select: { name: true } });
  if (!project) throw new HttpError(404, "Not found");
  const { files, folders } = await readProjectFiles(db, projectId);
  const zippable: Zippable = {};
  for (const folder of folders) zippable[`${folder}/`] = new Uint8Array(0);
  for (const file of files) zippable[file.path] = new TextEncoder().encode(file.text);
  const safeName =
    project.name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "project";
  return { filename: `${safeName}.zip`, zip: zipSync(zippable, { level: 6 }) };
}
