import * as Y from "yjs";
import { FILES_MAP, LIMITS, isValidId, parseFileEntry } from "@paircode/protocol";

/**
 * Checks an editor's update to a project document (the file tree) before we apply it.
 * Returns why it is unacceptable, or null if it is fine.
 *
 * Never trust the client: our UI validates paths too, but a modified client could write
 * `../../etc/passwd`, a 10 MB "path", a nested Y type, or 100,000 files. The update is
 * applied to a throwaway copy, and every entry it touched is checked:
 *   - the only root type is the `files` map;
 *   - keys are valid ids, values are well-formed FileEntry objects with safe paths;
 *   - the project stays within LIMITS.maxFilesPerProject.
 * Two entries with the same path are allowed: two people can create `a.ts` at the same
 * moment, and CRDT merges must never be refused after the fact. The UI shows both.
 */
export function projectUpdateError(doc: Y.Doc, update: Uint8Array): string | null {
  const probe = new Y.Doc();
  try {
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
    const files = probe.getMap(FILES_MAP);
    const changed = new Set<string>();
    files.observe((event) => {
      for (const key of event.keysChanged) changed.add(key);
    });
    Y.applyUpdate(probe, update);

    for (const name of probe.share.keys()) {
      if (name !== FILES_MAP) return `unexpected root type "${name.slice(0, 40)}"`;
    }
    if (files.size > LIMITS.maxFilesPerProject) {
      return `more than ${LIMITS.maxFilesPerProject} files`;
    }
    for (const key of changed) {
      if (!isValidId(key)) return "invalid file id";
      const value = files.get(key);
      if (value === undefined) continue; // a deletion
      if (!parseFileEntry(value)) return `invalid entry for ${key}`;
    }
    return null;
  } finally {
    probe.destroy();
  }
}
