import diff from "fast-diff";
import type * as Y from "yjs";

/**
 * Restoring a version (spec: "restore applies the difference as a new update, so restoring
 * is itself undoable and syncs to everyone").
 *
 * We don't replace the document with the old one: we compute the difference between the
 * live text and the old text and apply just that, as ordinary deletes and inserts in ONE
 * transaction. Consequences:
 *   - it syncs like any edit, so everyone sees the restore at once;
 *   - with `origin` = this tab's Monaco binding, the per-user UndoManager records it, so
 *     one Ctrl+Z brings the text back;
 *   - text that a teammate types during the restore merges as a concurrent edit;
 *   - unchanged parts keep their identity, so comment anchors and cursors there survive.
 *
 * Returns how many characters were deleted and inserted.
 */
export function restoreText(
  text: Y.Text,
  target: string,
  origin: unknown,
): { deleted: number; inserted: number } {
  const doc = text.doc;
  if (!doc) throw new Error("Y.Text is not attached to a document");
  const current = text.toString();
  let deleted = 0;
  let inserted = 0;
  if (current === target) return { deleted, inserted };
  // A character diff is minimal; cleaning it up to semantic boundaries isn't needed for
  // correctness and would only make the undo step coarser.
  const ops = diff(current, target);
  doc.transact(() => {
    let index = 0;
    for (const [op, chunk] of ops) {
      if (op === diff.EQUAL) {
        index += chunk.length;
      } else if (op === diff.DELETE) {
        text.delete(index, chunk.length);
        deleted += chunk.length;
      } else {
        text.insert(index, chunk);
        index += chunk.length;
        inserted += chunk.length;
      }
    }
  }, origin);
  return { deleted, inserted };
}
