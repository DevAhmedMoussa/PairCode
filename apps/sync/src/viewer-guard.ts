import * as Y from "yjs";

/**
 * Would applying `update` change `doc`? Used to tell a viewer's harmless handshake reply
 * from an attempted edit.
 *
 * Why not just "drop everything from viewers"? Every client answers the server's step 1
 * with a step 2, and Yjs always includes the sender's *whole* delete set in it. A viewer's
 * step 2 is therefore usually non-empty even though it contains nothing new.
 *
 * 1. Any struct reaching past our state vector is new content: a change. We read the
 *    structs directly. Don't use Y.encodeStateVectorFromUpdate here: it only counts a
 *    client whose structs start at clock 0, so a viewer's 2nd, 3rd... edit (which builds on
 *    the 1st, which we refused) would look empty.
 * 2. Otherwise only the delete set can matter: apply it to a throwaway copy and compare
 *    snapshots (state vector + delete set). The real document is never touched.
 */
export function wouldChange(doc: Y.Doc, update: Uint8Array): boolean {
  const decoded = Y.decodeUpdate(update);
  const mine = Y.decodeStateVector(Y.encodeStateVector(doc));
  for (const struct of decoded.structs) {
    if (struct instanceof Y.Skip) continue; // a gap marker in merged updates, not content
    if (struct.id.clock + struct.length > (mine.get(struct.id.client) ?? 0)) return true;
  }
  if (decoded.ds.clients.size === 0) return false;

  const probe = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
    const before = Y.snapshot(probe);
    Y.applyUpdate(probe, update);
    return !Y.equalSnapshots(before, Y.snapshot(probe));
  } finally {
    probe.destroy();
  }
}
