import * as Y from "yjs";
import type { PrismaClient, Role } from "@paircode/db";
import { canEdit, fileRoom, isValidId } from "@paircode/protocol";
import { loadStoredDoc, textOf } from "./documents";
import { HttpError, forbidden, notFound, requireMember } from "./projects";

/**
 * Phase 5 business rules: version history, line comments and chat. Same conventions as
 * projects.ts: every function takes the acting user's id and checks permissions itself,
 * non-members get 404, and the web app never touches a live document directly; it reads
 * and writes Postgres, which the sync server also reads (versions) or doesn't need (comments,
 * chat).
 */

export const LIMITS_PHASE5 = {
  labelLength: 80,
  commentLength: 4_000,
  anchorBytes: 256,
  commentsPerFile: 1_000,
  chatLength: 2_000,
  chatPage: 100,
  chatBurst: 10,
  chatBurstWindowMs: 10_000,
} as const;

/** The caller's role, after checking the file belongs to the project. */
async function requireFile(
  db: PrismaClient,
  projectId: string,
  fileId: string,
  userId: string,
): Promise<Role> {
  const role = await requireMember(db, projectId, userId);
  if (!isValidId(fileId)) throw notFound();
  const doc = await db.document.findUnique({
    where: { name: fileRoom(fileId) },
    select: { projectId: true },
  });
  if (doc?.projectId !== projectId) throw notFound();
  return role;
}

// --- Version history ---------------------------------------------------------------------

export type VersionSummary = {
  id: string;
  label: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
};

/**
 * A file's versions, newest first: the sync server's automatic snapshots (at most one per
 * 10 minutes of activity, plus one when the file goes idle) and named ones.
 */
export async function listVersions(
  db: PrismaClient,
  projectId: string,
  fileId: string,
  userId: string,
): Promise<VersionSummary[]> {
  await requireFile(db, projectId, fileId, userId);
  const rows = await db.docSnapshot.findMany({
    where: { docName: fileRoom(fileId) },
    orderBy: { id: "desc" },
    take: 200,
    select: {
      id: true,
      label: true,
      createdAt: true,
      createdBy: { select: { id: true, name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id.toString(),
    label: r.label,
    createdAt: r.createdAt.toISOString(),
    createdBy: r.createdBy,
  }));
}

export async function readVersion(
  db: PrismaClient,
  projectId: string,
  fileId: string,
  versionId: string,
  userId: string,
): Promise<VersionSummary & { text: string }> {
  await requireFile(db, projectId, fileId, userId);
  if (!/^\d{1,19}$/.test(versionId)) throw notFound();
  const row = await db.docSnapshot.findFirst({
    where: { id: BigInt(versionId), docName: fileRoom(fileId) },
    select: {
      id: true,
      label: true,
      state: true,
      createdAt: true,
      createdBy: { select: { id: true, name: true } },
    },
  });
  if (!row) throw notFound();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, row.state);
  return {
    id: row.id.toString(),
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    text: textOf(doc),
  };
}

/**
 * Names the current saved state of a file ("before refactor"). Named versions are kept
 * forever; automatic ones for 30 days. Built from Postgres, so it can miss the last
 * ≤ 500 ms of typing that the sync server hasn't flushed yet. The sync server always loads
 * from the snapshot covering the most log rows, so adding this one can never hide rows.
 */
export async function nameVersion(
  db: PrismaClient,
  projectId: string,
  fileId: string,
  userId: string,
  label: string,
): Promise<VersionSummary> {
  const role = await requireFile(db, projectId, fileId, userId);
  if (!canEdit(role)) throw forbidden();
  const { doc, lastUpdateId } = await loadStoredDoc(db, fileRoom(fileId));
  const row = await db.docSnapshot.create({
    data: {
      docName: fileRoom(fileId),
      state: Buffer.from(Y.encodeStateAsUpdate(doc)),
      stateVector: Buffer.from(Y.encodeStateVector(doc)),
      lastUpdateId,
      label,
      createdById: userId,
    },
    select: {
      id: true,
      label: true,
      createdAt: true,
      createdBy: { select: { id: true, name: true } },
    },
  });
  return {
    id: row.id.toString(),
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  };
}

// --- Line comments -----------------------------------------------------------------------

const authorSelect = { select: { id: true, name: true, avatarUrl: true, color: true } } as const;

export type CommentView = {
  id: string;
  parentId: string | null;
  /** base64 of a Yjs RelativePosition; resolved to a line by the client. */
  anchor: string;
  body: string;
  resolved: boolean;
  createdAt: string;
  editedAt: string | null;
  author: { id: string; name: string; avatarUrl: string | null; color: string };
};

function toView(c: {
  id: string;
  parentId: string | null;
  anchor: Uint8Array;
  body: string;
  resolved: boolean;
  createdAt: Date;
  editedAt: Date | null;
  author: CommentView["author"];
}): CommentView {
  return {
    id: c.id,
    parentId: c.parentId,
    anchor: Buffer.from(c.anchor).toString("base64"),
    body: c.body,
    resolved: c.resolved,
    createdAt: c.createdAt.toISOString(),
    editedAt: c.editedAt?.toISOString() ?? null,
    author: c.author,
  };
}

const commentSelect = {
  id: true,
  parentId: true,
  anchor: true,
  body: true,
  resolved: true,
  createdAt: true,
  editedAt: true,
  author: authorSelect,
} as const;

export async function listComments(
  db: PrismaClient,
  projectId: string,
  fileId: string,
  userId: string,
): Promise<CommentView[]> {
  await requireFile(db, projectId, fileId, userId);
  const rows = await db.comment.findMany({
    where: { projectId, fileId },
    orderBy: { createdAt: "asc" },
    select: commentSelect,
  });
  return rows.map(toView);
}

/**
 * Any member may comment, viewers included (spec: a reviewer "can follow and comment").
 * Threads are one level deep: a reply shares its parent's anchor.
 */
export async function createComment(
  db: PrismaClient,
  projectId: string,
  fileId: string,
  userId: string,
  input: { body: string; anchor?: string; parentId?: string },
): Promise<CommentView> {
  await requireFile(db, projectId, fileId, userId);
  let anchor: Buffer;
  if (input.parentId) {
    const parent = await db.comment.findUnique({
      where: { id: input.parentId },
      select: { projectId: true, fileId: true, parentId: true, anchor: true },
    });
    if (!parent || parent.projectId !== projectId || parent.fileId !== fileId) throw notFound();
    if (parent.parentId) throw new HttpError(400, "Reply to the thread, not to a reply");
    anchor = Buffer.from(parent.anchor);
  } else {
    if (!input.anchor) throw new HttpError(400, "A comment needs a line");
    anchor = Buffer.from(input.anchor, "base64");
    if (anchor.length === 0 || anchor.length > LIMITS_PHASE5.anchorBytes) {
      throw new HttpError(400, "Invalid anchor");
    }
  }
  const count = await db.comment.count({ where: { projectId, fileId } });
  if (count >= LIMITS_PHASE5.commentsPerFile) {
    throw new HttpError(409, `A file can have at most ${LIMITS_PHASE5.commentsPerFile} comments`);
  }
  const row = await db.comment.create({
    data: {
      projectId,
      fileId,
      anchor: new Uint8Array(anchor),
      authorId: userId,
      body: input.body,
      parentId: input.parentId ?? null,
    },
    select: commentSelect,
  });
  return toView(row);
}

async function loadComment(db: PrismaClient, projectId: string, commentId: string) {
  const comment = await db.comment.findUnique({
    where: { id: commentId },
    select: { projectId: true, authorId: true, parentId: true },
  });
  if (!comment || comment.projectId !== projectId) throw notFound();
  return comment;
}

/**
 * Editing the text: the author only. Resolving or reopening a thread: its author, or
 * anyone who can edit the code (the person who fixed the issue).
 */
export async function updateComment(
  db: PrismaClient,
  projectId: string,
  commentId: string,
  userId: string,
  input: { body?: string; resolved?: boolean },
): Promise<CommentView> {
  const role = await requireMember(db, projectId, userId);
  const comment = await loadComment(db, projectId, commentId);
  const isAuthor = comment.authorId === userId;
  if (input.body !== undefined && !isAuthor) throw forbidden();
  if (input.resolved !== undefined) {
    if (comment.parentId) throw new HttpError(400, "Resolve the thread, not a reply");
    if (!isAuthor && !canEdit(role)) throw forbidden();
  }
  const row = await db.comment.update({
    where: { id: commentId },
    data: {
      ...(input.body !== undefined ? { body: input.body, editedAt: new Date() } : {}),
      ...(input.resolved !== undefined ? { resolved: input.resolved } : {}),
    },
    select: commentSelect,
  });
  return toView(row);
}

/** The author, or the project owner (moderation). Deleting a thread deletes its replies. */
export async function deleteComment(
  db: PrismaClient,
  projectId: string,
  commentId: string,
  userId: string,
): Promise<void> {
  const role = await requireMember(db, projectId, userId);
  const comment = await loadComment(db, projectId, commentId);
  if (comment.authorId !== userId && role !== "OWNER") throw forbidden();
  await db.comment.delete({ where: { id: commentId } });
}

// --- Chat --------------------------------------------------------------------------------

export type ChatView = {
  id: string;
  body: string;
  createdAt: string;
  author: CommentView["author"];
};

/** The last 100 messages (oldest first), or, with `after`, the ones newer than that id. */
export async function listChat(
  db: PrismaClient,
  projectId: string,
  userId: string,
  after?: string,
): Promise<ChatView[]> {
  await requireMember(db, projectId, userId);
  const select = { id: true, body: true, createdAt: true, author: authorSelect } as const;
  const rows =
    after && /^\d{1,19}$/.test(after)
      ? await db.chatMessage.findMany({
          where: { projectId, id: { gt: BigInt(after) } },
          orderBy: { id: "asc" },
          take: LIMITS_PHASE5.chatPage * 2,
          select,
        })
      : (
          await db.chatMessage.findMany({
            where: { projectId },
            orderBy: { id: "desc" },
            take: LIMITS_PHASE5.chatPage,
            select,
          })
        ).reverse();
  return rows.map((r) => ({
    id: r.id.toString(),
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    author: r.author,
  }));
}

/** Any member may chat; at most 10 messages per 10 seconds per person per project. */
export async function postChat(
  db: PrismaClient,
  projectId: string,
  userId: string,
  body: string,
): Promise<ChatView> {
  await requireMember(db, projectId, userId);
  const recent = await db.chatMessage.count({
    where: {
      projectId,
      authorId: userId,
      createdAt: { gt: new Date(Date.now() - LIMITS_PHASE5.chatBurstWindowMs) },
    },
  });
  if (recent >= LIMITS_PHASE5.chatBurst) throw new HttpError(429, "Slow down a little");
  const row = await db.chatMessage.create({
    data: { projectId, authorId: userId, body },
    select: { id: true, body: true, createdAt: true, author: authorSelect },
  });
  return {
    id: row.id.toString(),
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    author: row.author,
  };
}
