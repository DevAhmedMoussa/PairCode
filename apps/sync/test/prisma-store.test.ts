import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createPrismaClient, type PrismaClient } from "@paircode/db";
import { DocPersistence, loadDoc, LOAD_ORIGIN } from "../src/persistence.js";
import { PrismaAccessStore, PrismaDocStore } from "../src/prisma-stores.js";

/**
 * Integration tests against a real Postgres (CI provides one; locally use the compose
 * database: TEST_DATABASE_URL=postgresql://paircode:paircode@localhost:5433/paircode_test).
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Prisma stores (real Postgres)", () => {
  let db: PrismaClient;
  const suffix = `${process.pid}_${Date.now()}`;
  const projectId = `proj_${suffix}`;
  const docName = `file:doc_${suffix}`;

  beforeAll(async () => {
    db = createPrismaClient(url);
    await db.user.create({
      data: {
        id: `user_${suffix}`,
        githubId: Math.floor(Math.random() * 1e9),
        name: "T",
        color: "#000",
      },
    });
    await db.project.create({
      data: {
        id: projectId,
        name: "t",
        ownerId: `user_${suffix}`,
        members: { create: { userId: `user_${suffix}`, role: "VIEWER" } },
        documents: { create: { name: docName, kind: "FILE" } },
      },
    });
  });

  afterAll(async () => {
    await db.project.delete({ where: { id: projectId } }); // cascades to documents, logs, snapshots
    await db.user.delete({ where: { id: `user_${suffix}` } });
    await db.$disconnect();
  });

  it("access store reads document ownership and the current role", async () => {
    const access = new PrismaAccessStore(db);
    expect(await access.documentProject(docName)).toBe(projectId);
    expect(await access.documentProject("file:nope")).toBeNull();
    expect(await access.memberRole(projectId, `user_${suffix}`)).toBe("VIEWER");
    expect(await access.memberRole(projectId, "stranger")).toBeNull();
  });

  it("flush, compaction and reload keep the content identical", async () => {
    const store = new PrismaDocStore(db);
    const loaded = await loadDoc(store, docName);
    const persistence = new DocPersistence(store, docName, loaded.doc, loaded, {
      compactAfterRows: 3,
    });
    loaded.doc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== LOAD_ORIGIN) persistence.enqueue(u);
    });
    const text = loaded.doc.getText("content");
    for (let i = 0; i < 7; i++) {
      text.insert(text.length, `row ${i};`);
      if (i % 2) text.delete(0, 2);
      await persistence.flush();
    }

    const rows = await db.docUpdate.count({ where: { docName } });
    const snaps = await db.docSnapshot.count({ where: { docName } });
    expect(snaps).toBeGreaterThanOrEqual(1);
    expect(rows).toBeLessThan(3);

    const reloaded = (await loadDoc(store, docName)).doc;
    expect(reloaded.getText("content").toString()).toBe(text.toString());
    expect(Y.encodeStateVector(reloaded)).toEqual(Y.encodeStateVector(loaded.doc));
  });
});
