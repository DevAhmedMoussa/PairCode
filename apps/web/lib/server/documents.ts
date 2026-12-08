import * as Y from "yjs";
import type { PrismaClient } from "@paircode/db";

/**
 * Reads a document the way the sync server loads it: the latest snapshot, then every later
 * log row in order. What it returns can lag the live document by the sync server's flush
 * window (at most 500 ms of typing); callers that show it say "saved".
 */
export async function loadStoredDoc(
  db: PrismaClient,
  docName: string,
): Promise<{ doc: Y.Doc; lastUpdateId: bigint }> {
  const snapshot = await db.docSnapshot.findFirst({
    where: { docName },
    orderBy: { lastUpdateId: "desc" },
    select: { state: true, lastUpdateId: true },
  });
  const rows = await db.docUpdate.findMany({
    where: { docName, id: { gt: snapshot?.lastUpdateId ?? 0n } },
    orderBy: { id: "asc" },
    select: { id: true, update: true },
  });
  const doc = new Y.Doc();
  if (snapshot) Y.applyUpdate(doc, snapshot.state);
  for (const row of rows) Y.applyUpdate(doc, row.update);
  return { doc, lastUpdateId: rows.at(-1)?.id ?? snapshot?.lastUpdateId ?? 0n };
}

/** The text of a file document (`Y.Text "content"`). */
export function textOf(doc: Y.Doc): string {
  return doc.getText("content").toString();
}
