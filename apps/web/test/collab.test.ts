import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createPrismaClient, type PrismaClient } from "@paircode/db";
import { fileRoom } from "@paircode/protocol";
import {
  LIMITS_PHASE5,
  createComment,
  deleteComment,
  listChat,
  listComments,
  listVersions,
  nameVersion,
  postChat,
  readVersion,
  updateComment,
} from "../lib/server/collab";
import { HttpError, createProject } from "../lib/server/projects";

/** Phase 5 business rules (versions, comments, chat) against a real Postgres. */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("versions, comments and chat (real Postgres)", () => {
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

  /** A project with an editor and a viewer; returns it and its main.ts file id. */
  async function setup() {
    const p = await createProject(db, ids.owner, `Collab ${projects.length}`);
    projects.push(p.id);
    await db.projectMember.createMany({
      data: [
        { projectId: p.id, userId: ids.editor, role: "EDITOR" },
        { projectId: p.id, userId: ids.viewer, role: "VIEWER" },
      ],
    });
    const file = await db.document.findFirstOrThrow({
      where: { projectId: p.id, kind: "FILE" },
      select: { name: true },
    });
    return { projectId: p.id, fileId: file.name.slice("file:".length) };
  }

  /** Appends text to a file's stored log, as the sync server would. */
  async function type(fileId: string, text: string) {
    const doc = new Y.Doc();
    const rows = await db.docUpdate.findMany({ where: { docName: fileRoom(fileId) } });
    rows.forEach((r) => Y.applyUpdate(doc, r.update));
    const before = Y.encodeStateVector(doc);
    doc.getText("content").insert(doc.getText("content").length, text);
    await db.docUpdate.create({
      data: { docName: fileRoom(fileId), update: Buffer.from(Y.encodeStateAsUpdate(doc, before)) },
    });
  }

  beforeAll(async () => {
    db = createPrismaClient(url);
    ids.owner = await user("Owner", 5);
    ids.editor = await user("Editor", 6);
    ids.viewer = await user("Viewer", 7);
    ids.stranger = await user("Stranger", 8);
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { id: { in: projects } } });
    await db.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await db.$disconnect();
  });

  it("names a version from the saved text; viewers can read but not name; strangers get 404", async () => {
    const { projectId, fileId } = await setup();
    await type(fileId, "\n// before refactor");
    const named = await nameVersion(db, projectId, fileId, ids.editor, "before refactor");
    expect(named.label).toBe("before refactor");
    expect(named.createdBy?.id).toBe(ids.editor);

    await type(fileId, "\n// after");
    const list = await listVersions(db, projectId, fileId, ids.viewer);
    expect(list[0]?.id).toBe(named.id);
    const version = await readVersion(db, projectId, fileId, named.id, ids.viewer);
    expect(version.text).toContain("// before refactor");
    expect(version.text).not.toContain("// after");

    await expectStatus(nameVersion(db, projectId, fileId, ids.viewer, "x"), 403);
    await expectStatus(listVersions(db, projectId, fileId, ids.stranger), 404);
    await expectStatus(readVersion(db, projectId, fileId, "abc", ids.owner), 404);
    await expectStatus(readVersion(db, projectId, fileId, "999999999", ids.owner), 404);
  });

  it("a file of another project is not found, even for a member", async () => {
    const a = await setup();
    const b = await setup();
    await expectStatus(listVersions(db, a.projectId, b.fileId, ids.owner), 404);
    await expectStatus(listComments(db, a.projectId, b.fileId, ids.owner), 404);
  });

  it("comments: anyone comments, replies inherit the anchor, one level deep", async () => {
    const { projectId, fileId } = await setup();
    const anchor = Buffer.from([1, 2, 3]).toString("base64");
    const thread = await createComment(db, projectId, fileId, ids.viewer, {
      body: "Why is this here?",
      anchor,
    });
    const reply = await createComment(db, projectId, fileId, ids.editor, {
      body: "Legacy",
      parentId: thread.id,
    });
    expect(reply.anchor).toBe(anchor);
    expect(reply.parentId).toBe(thread.id);
    await expectStatus(
      createComment(db, projectId, fileId, ids.owner, { body: "x", parentId: reply.id }),
      400,
    );
    await expectStatus(createComment(db, projectId, fileId, ids.owner, { body: "no line" }), 400);
    await expectStatus(
      createComment(db, projectId, fileId, ids.owner, {
        body: "huge anchor",
        anchor: Buffer.alloc(LIMITS_PHASE5.anchorBytes + 1).toString("base64"),
      }),
      400,
    );
    await expectStatus(
      createComment(db, projectId, fileId, ids.stranger, { body: "x", anchor }),
      404,
    );
    const list = await listComments(db, projectId, fileId, ids.owner);
    expect(list.map((c) => c.id)).toEqual([thread.id, reply.id]);
  });

  it("comments: only the author edits; author or editors resolve; author or owner deletes", async () => {
    const { projectId, fileId } = await setup();
    const anchor = Buffer.from([9]).toString("base64");
    const thread = await createComment(db, projectId, fileId, ids.viewer, { body: "typo", anchor });
    const reply = await createComment(db, projectId, fileId, ids.editor, {
      body: "fixed",
      parentId: thread.id,
    });

    await expectStatus(updateComment(db, projectId, thread.id, ids.editor, { body: "x" }), 403);
    const edited = await updateComment(db, projectId, thread.id, ids.viewer, { body: "typo!" });
    expect(edited.body).toBe("typo!");
    expect(edited.editedAt).not.toBeNull();

    const resolved = await updateComment(db, projectId, thread.id, ids.editor, { resolved: true });
    expect(resolved.resolved).toBe(true);
    await expectStatus(updateComment(db, projectId, reply.id, ids.editor, { resolved: true }), 400);

    const other = await createComment(db, projectId, fileId, ids.editor, { body: "mine", anchor });
    await expectStatus(updateComment(db, projectId, other.id, ids.viewer, { resolved: true }), 403);
    await expectStatus(deleteComment(db, projectId, other.id, ids.viewer), 403);
    await deleteComment(db, projectId, other.id, ids.owner);

    // Deleting a thread deletes its replies.
    await deleteComment(db, projectId, thread.id, ids.viewer);
    expect(await listComments(db, projectId, fileId, ids.owner)).toEqual([]);
    // Another project's comment id is not found.
    const elsewhere = await setup();
    await expectStatus(deleteComment(db, elsewhere.projectId, reply.id, ids.owner), 404);
  });

  it("chat: members post and page with `after`; bursts are limited", async () => {
    const { projectId } = await setup();
    const first = await postChat(db, projectId, ids.viewer, "hello");
    const second = await postChat(db, projectId, ids.editor, "hi!");
    expect((await listChat(db, projectId, ids.owner)).map((m) => m.body)).toEqual(["hello", "hi!"]);
    expect((await listChat(db, projectId, ids.owner, first.id)).map((m) => m.id)).toEqual([
      second.id,
    ]);
    await expectStatus(postChat(db, projectId, ids.stranger, "x"), 404);
    await expectStatus(listChat(db, projectId, ids.stranger), 404);

    for (let i = 1; i < LIMITS_PHASE5.chatBurst; i++)
      await postChat(db, projectId, ids.viewer, `${i}`);
    await expectStatus(postChat(db, projectId, ids.viewer, "one too many"), 429);
    // The limit is per person.
    await postChat(db, projectId, ids.owner, "still fine");
  });
});
