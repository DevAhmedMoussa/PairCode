import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createPrismaClient, type PrismaClient } from "@paircode/db";
import { FILES_MAP, verifySyncToken, type FileEntry } from "@paircode/protocol";
import {
  HttpError,
  acceptInvite,
  changeRole,
  createFile,
  createFiles,
  createInvite,
  createProject,
  ensureProjectTree,
  describeInvite,
  issueSyncToken,
  listProjects,
  removeMember,
  revokeInvite,
} from "../lib/server/projects";

/** Business rules against a real Postgres (CI provides one). */
const url = process.env.TEST_DATABASE_URL;
const SECRET = "s".repeat(40);

describe.skipIf(!url)("projects, members and invites (real Postgres)", () => {
  let db: PrismaClient;
  const run = `${process.pid}${Date.now()}`;
  const ids = { owner: "", editor: "", viewer: "", stranger: "" };
  const projects: string[] = [];

  async function user(name: string, n: number) {
    const u = await db.user.create({
      data: { githubId: -Number(`${n}${run.slice(-7)}`), name, color: "#123456" },
    });
    return u.id;
  }

  async function expectStatus(promise: Promise<unknown>, status: number) {
    await expect(promise).rejects.toSatisfy((e) => e instanceof HttpError && e.status === status);
  }

  beforeAll(async () => {
    db = createPrismaClient(url);
    ids.owner = await user("Owner", 1);
    ids.editor = await user("Editor", 2);
    ids.viewer = await user("Viewer", 3);
    ids.stranger = await user("Stranger", 4);
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { id: { in: projects } } });
    await db.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await db.$disconnect();
  });

  async function newProject() {
    const p = await createProject(db, ids.owner, `Project ${projects.length}`);
    projects.push(p.id);
    return p.id;
  }

  async function readDoc(name: string): Promise<Y.Doc> {
    const doc = new Y.Doc();
    const rows = await db.docUpdate.findMany({ where: { docName: name }, orderBy: { id: "asc" } });
    for (const r of rows) Y.applyUpdate(doc, new Uint8Array(r.update));
    return doc;
  }

  it("creating a project makes the owner a member, seeds a file tree and the first file", async () => {
    const id = await newProject();
    expect((await listProjects(db, ids.owner)).find((p) => p.id === id)?.role).toBe("OWNER");

    const tree = (await readDoc(`project:${id}`)).getMap<FileEntry>(FILES_MAP);
    expect(tree.size).toBe(1);
    const [fileId, entry] = [...tree.entries()][0]!;
    expect(entry.path).toBe("main.ts");
    expect(entry.createdBy).toBe(ids.owner);

    const docs = await db.document.findMany({ where: { projectId: id } });
    expect(docs.map((d) => d.name).sort()).toEqual([`file:${fileId}`, `project:${id}`].sort());
    expect((await readDoc(`file:${fileId}`)).getText("content").toString()).toContain("Project");
  });

  it("createFile: editors register documents, viewers can't, strangers get 404", async () => {
    const id = await newProject();
    await db.projectMember.createMany({
      data: [
        { projectId: id, userId: ids.editor, role: "EDITOR" },
        { projectId: id, userId: ids.viewer, role: "VIEWER" },
      ],
    });
    const { fileId } = await createFile(db, id, ids.editor);
    expect(fileId).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const doc = await db.document.findUnique({ where: { name: `file:${fileId}` } });
    expect(doc?.projectId).toBe(id);
    await expectStatus(createFile(db, id, ids.viewer), 403);
    await expectStatus(createFile(db, id, ids.stranger), 404);
  });

  it("createFiles registers a batch for uploads, within the per-request and project limits", async () => {
    const id = await newProject();
    await db.projectMember.createMany({
      data: [
        { projectId: id, userId: ids.editor, role: "EDITOR" },
        { projectId: id, userId: ids.viewer, role: "VIEWER" },
      ],
    });
    const { fileIds } = await createFiles(db, id, ids.editor, 5);
    expect(new Set(fileIds).size).toBe(5);
    const docs = await db.document.count({
      where: { projectId: id, name: { in: fileIds.map((f) => `file:${f}`) } },
    });
    expect(docs).toBe(5);
    await expectStatus(createFiles(db, id, ids.editor, 0), 400);
    await expectStatus(createFiles(db, id, ids.editor, 201), 400);
    await expectStatus(createFiles(db, id, ids.viewer, 2), 403);
    await expectStatus(createFiles(db, id, ids.stranger, 2), 404);
  });

  it("ensureProjectTree gives a Phase 2 project its tree once, and never touches a used one", async () => {
    const id = await newProject();
    // Make it look like a Phase 2 project: main file id = project id, empty project doc.
    await db.docUpdate.deleteMany({ where: { docName: `project:${id}` } });
    await db.document.create({ data: { name: `file:${id}`, kind: "FILE", projectId: id } });

    await Promise.all([ensureProjectTree(db, id), ensureProjectTree(db, id)]);
    const tree = (await readDoc(`project:${id}`)).getMap<FileEntry>(FILES_MAP);
    expect([...tree.keys()]).toEqual([id]);
    expect(tree.get(id)?.path).toBe("main.ts");

    // Once written, it's left alone (even if someone later empties the tree).
    const before = await db.docUpdate.count({ where: { docName: `project:${id}` } });
    await ensureProjectTree(db, id);
    expect(await db.docUpdate.count({ where: { docName: `project:${id}` } })).toBe(before);
  });

  it("invites: accept, max uses, expiry and revocation", async () => {
    const id = await newProject();
    const once = await createInvite(db, id, ids.owner, {
      role: "EDITOR",
      expiresInDays: 7,
      maxUses: 1,
    });
    expect(once.token.length).toBeGreaterThanOrEqual(32);

    expect(await acceptInvite(db, once.token, ids.editor)).toMatchObject({
      role: "EDITOR",
      joined: true,
    });
    await expectStatus(acceptInvite(db, once.token, ids.viewer), 410); // used up
    expect(await describeInvite(db, once.token)).toBeNull();

    const revoked = await createInvite(db, id, ids.owner, {
      role: "VIEWER",
      expiresInDays: 7,
      maxUses: null,
    });
    await revokeInvite(db, id, ids.owner, revoked.token);
    await expectStatus(acceptInvite(db, revoked.token, ids.viewer), 410);

    const expired = await createInvite(db, id, ids.owner, {
      role: "VIEWER",
      expiresInDays: 1,
      maxUses: null,
    });
    await db.invite.update({
      where: { token: expired.token },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await expectStatus(acceptInvite(db, expired.token, ids.viewer), 410);
  });

  it("an invite never demotes an existing member and doesn't use up a slot", async () => {
    const id = await newProject();
    const inv = await createInvite(db, id, ids.owner, {
      role: "VIEWER",
      expiresInDays: 7,
      maxUses: 1,
    });
    expect(await acceptInvite(db, inv.token, ids.owner)).toMatchObject({
      role: "OWNER",
      joined: false,
    });
    expect(await acceptInvite(db, inv.token, ids.viewer)).toMatchObject({
      role: "VIEWER",
      joined: true,
    });
  });

  it("two people racing for the last use: exactly one gets in", async () => {
    const id = await newProject();
    const inv = await createInvite(db, id, ids.owner, {
      role: "EDITOR",
      expiresInDays: 7,
      maxUses: 1,
    });
    const results = await Promise.allSettled([
      acceptInvite(db, inv.token, ids.editor),
      acceptInvite(db, inv.token, ids.viewer),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.projectMember.count({ where: { projectId: id } })).toBe(2); // owner + winner
  });

  it("only the owner manages members and invites; the owner can't be demoted or removed", async () => {
    const id = await newProject();
    const inv = await createInvite(db, id, ids.owner, {
      role: "EDITOR",
      expiresInDays: 7,
      maxUses: null,
    });
    await acceptInvite(db, inv.token, ids.editor);
    await acceptInvite(db, inv.token, ids.viewer);

    await expectStatus(
      createInvite(db, id, ids.editor, { role: "EDITOR", expiresInDays: 1, maxUses: null }),
      403,
    );
    await expectStatus(changeRole(db, id, ids.editor, ids.viewer, "VIEWER"), 403);
    await expectStatus(removeMember(db, id, ids.editor, ids.viewer), 403);
    await expectStatus(changeRole(db, id, ids.owner, ids.owner, "VIEWER"), 400);
    await expectStatus(removeMember(db, id, ids.owner, ids.owner), 400);

    await changeRole(db, id, ids.owner, ids.viewer, "VIEWER");
    await removeMember(db, id, ids.viewer, ids.viewer); // leaving is allowed
    await expectStatus(issueSyncToken(db, id, ids.viewer, SECRET), 404);
  });

  it("non-members get 404 (not 403), so project ids can't be probed", async () => {
    const id = await newProject();
    await expectStatus(issueSyncToken(db, id, ids.stranger, SECRET), 404);
    await expectStatus(
      createInvite(db, id, ids.stranger, { role: "EDITOR", expiresInDays: 1, maxUses: null }),
      404,
    );
  });

  it("issues a sync token with the user's verified identity and project", async () => {
    const id = await newProject();
    const { token, role, user } = await issueSyncToken(db, id, ids.owner, SECRET);
    expect(role).toBe("OWNER");
    const verified = await verifySyncToken(token, SECRET);
    expect(verified).toEqual({ ok: true, claims: { sub: ids.owner, pid: id, user } });
    expect(user).toMatchObject({ id: ids.owner, name: "Owner", color: "#123456" });
  });
});
