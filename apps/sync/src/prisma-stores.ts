import type { PrismaClient, Role } from "@paircode/db";
import type { AccessStore } from "./auth.js";
import type { DocStore, SnapshotInput, StoredDoc } from "./persistence.js";

export class PrismaAccessStore implements AccessStore {
  constructor(private readonly db: PrismaClient) {}

  async documentProject(docName: string): Promise<string | null> {
    const doc = await this.db.document.findUnique({
      where: { name: docName },
      select: { projectId: true },
    });
    return doc?.projectId ?? null;
  }

  async memberRole(projectId: string, userId: string): Promise<Role | null> {
    const member = await this.db.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId } },
      select: { role: true },
    });
    return member?.role ?? null;
  }
}

export class PrismaDocStore implements DocStore {
  constructor(private readonly db: PrismaClient) {}

  async load(docName: string): Promise<StoredDoc> {
    const snapshot = await this.db.docSnapshot.findFirst({
      where: { docName },
      // The snapshot that covers the most log rows, not the newest row: a named version
      // written by the web app can be newer yet cover fewer rows (it read the log before a
      // compaction deleted rows it didn't include). Picking it would skip those rows.
      orderBy: [{ lastUpdateId: "desc" }, { id: "desc" }],
      select: { state: true, lastUpdateId: true, createdAt: true },
    });
    const updates = await this.db.docUpdate.findMany({
      where: { docName, id: { gt: snapshot?.lastUpdateId ?? 0n } },
      orderBy: { id: "asc" },
      select: { id: true, update: true },
    });
    return {
      snapshot: snapshot && { ...snapshot, state: new Uint8Array(snapshot.state) },
      updates: updates.map((u) => ({ id: u.id, update: new Uint8Array(u.update) })),
    };
  }

  async append(docName: string, update: Uint8Array): Promise<bigint> {
    const row = await this.db.docUpdate.create({
      data: { docName, update: Buffer.from(update) },
      select: { id: true },
    });
    return row.id;
  }

  async compact(docName: string, snap: SnapshotInput, retainMs: number): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const created = await tx.docSnapshot.create({
        data: {
          docName,
          state: Buffer.from(snap.state),
          stateVector: Buffer.from(snap.stateVector),
          lastUpdateId: snap.upToId,
          label: snap.label ?? null,
        },
        select: { id: true },
      });
      await tx.docUpdate.deleteMany({ where: { docName, id: { lte: snap.upToId } } });
      await tx.docSnapshot.deleteMany({
        where: {
          docName,
          label: null,
          id: { not: created.id },
          createdAt: { lt: new Date(Date.now() - retainMs) },
        },
      });
    });
  }
}
