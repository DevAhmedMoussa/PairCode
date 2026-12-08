import * as Y from "yjs";
import type { PrismaClient } from "@paircode/db";

export type RoomSpec = {
  index: number;
  projectId: string;
  docName: string;
  users: Array<{ id: string; name: string }>;
};

/**
 * Creates the load test's users, projects and file documents (idempotent), and clears the
 * documents' history so every run starts from empty text. Every simulated user is an
 * EDITOR, because the sync server reads roles from Postgres at join, exactly as in
 * production: the load test goes through the real authorisation path.
 */
export async function seed(
  db: PrismaClient,
  rooms: number,
  usersPerRoom: number,
): Promise<RoomSpec[]> {
  const users = Array.from({ length: usersPerRoom }, (_, j) => ({
    id: `load-user-${j}`,
    name: `Load ${j}`,
  }));
  for (const [j, user] of users.entries()) {
    await db.user.upsert({
      where: { id: user.id },
      update: {},
      create: { id: user.id, githubId: -100_000 - j, name: user.name, color: "#64748b" },
    });
  }

  const specs: RoomSpec[] = [];
  for (let r = 0; r < rooms; r++) {
    const projectId = `load-project-${r}`;
    const docName = `file:load-${r}`;
    await db.project.upsert({
      where: { id: projectId },
      update: {},
      create: { id: projectId, name: `Load ${r}`, ownerId: users[0]!.id },
    });
    await db.projectMember.createMany({
      data: users.map((u) => ({ projectId, userId: u.id, role: "EDITOR" as const })),
      skipDuplicates: true,
    });
    await db.document.upsert({
      where: { name: docName },
      update: {},
      create: { name: docName, kind: "FILE", projectId },
    });
    specs.push({ index: r, projectId, docName, users });
  }
  await resetDocuments(db, specs);
  return specs;
}

/** Empties the documents' history, so a scenario never starts from a previous one's text. */
export async function resetDocuments(db: PrismaClient, specs: RoomSpec[]): Promise<void> {
  const names = specs.map((s) => s.docName);
  await db.docUpdate.deleteMany({ where: { docName: { in: names } } });
  await db.docSnapshot.deleteMany({ where: { docName: { in: names } } });
}

/** What Postgres holds for a document: latest snapshot plus later log rows, as the server loads it. */
export async function storedText(db: PrismaClient, docName: string): Promise<string> {
  const snapshot = await db.docSnapshot.findFirst({
    where: { docName },
    orderBy: { id: "desc" },
  });
  const rows = await db.docUpdate.findMany({
    where: { docName, id: { gt: snapshot?.lastUpdateId ?? 0n } },
    orderBy: { id: "asc" },
  });
  const doc = new Y.Doc();
  if (snapshot) Y.applyUpdate(doc, snapshot.state);
  for (const row of rows) Y.applyUpdate(doc, row.update);
  return doc.getText("content").toString();
}
