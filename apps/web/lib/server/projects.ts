import { randomBytes } from "node:crypto";
import * as Y from "yjs";
import type { PrismaClient, Role } from "@paircode/db";
import {
  FILES_MAP,
  LIMITS,
  canEdit,
  fileRoom,
  projectRoom,
  signSyncToken,
  type AwarenessUser,
  type FileEntry,
} from "@paircode/protocol";

/**
 * Business rules for projects, members and invites. Route handlers stay thin: they
 * authenticate, validate input, and call these. Every function takes the acting user's id
 * and checks permissions itself, so no caller can forget to.
 */

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = () => new HttpError(404, "Not found");
export const forbidden = () => new HttpError(403, "Forbidden");

/** File ids: 96 random bits, URL- and room-name-safe. */
export function newFileId(): string {
  return randomBytes(12).toString("base64url");
}

/** Returns the caller's role, or throws 404 (not 403, so project ids can't be probed). */
export async function requireMember(
  db: PrismaClient,
  projectId: string,
  userId: string,
): Promise<Role> {
  const member = await db.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true },
  });
  if (!member) throw notFound();
  return member.role;
}

async function requireOwner(db: PrismaClient, projectId: string, userId: string): Promise<void> {
  if ((await requireMember(db, projectId, userId)) !== "OWNER") throw forbidden();
}

/** Initial content, written as a Yjs update by the server so two clients can't both seed it. */
function welcomeUpdate(projectName: string): Uint8Array {
  const doc = new Y.Doc();
  doc
    .getText("content")
    .insert(0, `// ${projectName}\n// Share the invite link from Settings and edit together.\n`);
  return Y.encodeStateAsUpdate(doc);
}

/** A project-document update that adds one file-tree entry. */
export function treeEntryUpdate(fileId: string, entry: FileEntry): Uint8Array {
  const doc = new Y.Doc();
  doc.getMap(FILES_MAP).set(fileId, entry);
  return Y.encodeStateAsUpdate(doc);
}

export async function createProject(db: PrismaClient, userId: string, name: string) {
  return db.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: { name, ownerId: userId, members: { create: { userId, role: "OWNER" } } },
      select: { id: true, name: true },
    });
    const fileId = newFileId();
    const projectDoc = projectRoom(project.id);
    const fileDoc = fileRoom(fileId);
    await tx.document.createMany({
      data: [
        { name: projectDoc, kind: "PROJECT", projectId: project.id },
        { name: fileDoc, kind: "FILE", projectId: project.id },
      ],
    });
    const tree = treeEntryUpdate(fileId, {
      path: "main.ts",
      isDir: false,
      createdBy: userId,
      createdAt: Date.now(),
    });
    await tx.docUpdate.createMany({
      data: [
        { docName: projectDoc, update: Buffer.from(tree) },
        { docName: fileDoc, update: Buffer.from(welcomeUpdate(name)) },
      ],
    });
    return project;
  });
}

/**
 * Registers a new file's content document and returns its id. The client then adds the
 * file-tree entry to the project document. In this order the sync server only ever opens
 * documents that exist in Postgres (no room spam), and an entry never points at a document
 * that can't be opened. An id that is never used is an empty, harmless row.
 */
export async function createFile(db: PrismaClient, projectId: string, actorId: string) {
  const { fileIds } = await createFiles(db, projectId, actorId, 1);
  return { fileId: fileIds[0] as string };
}

/** Most file ids one request may register (uploads register in batches). */
export const MAX_FILES_PER_REQUEST = 200;

/** Registers `count` new file documents at once (an upload from the user's computer). */
export async function createFiles(
  db: PrismaClient,
  projectId: string,
  actorId: string,
  count: number,
) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_FILES_PER_REQUEST) {
    throw new HttpError(400, `Register between 1 and ${MAX_FILES_PER_REQUEST} files at a time`);
  }
  const role = await requireMember(db, projectId, actorId);
  if (!canEdit(role)) throw forbidden();
  const existing = await db.document.count({ where: { projectId, kind: "FILE" } });
  if (existing + count > LIMITS.maxFilesPerProject) {
    throw new HttpError(409, `A project can have at most ${LIMITS.maxFilesPerProject} files`);
  }
  const fileIds = Array.from({ length: count }, () => newFileId());
  await db.document.createMany({
    data: fileIds.map((id) => ({ name: fileRoom(id), kind: "FILE" as const, projectId })),
  });
  return { fileIds };
}

/**
 * Phase 2 projects had one file with id = projectId and an empty project document. Give
 * them a file tree once: only when the project document has never been written (no log
 * rows, no snapshots), so a tree that was emptied on purpose is left alone.
 */
export async function ensureProjectTree(db: PrismaClient, projectId: string): Promise<void> {
  const projectDoc = projectRoom(projectId);
  const [legacyFile, rows, snapshots] = await Promise.all([
    db.document.findUnique({ where: { name: fileRoom(projectId) }, select: { name: true } }),
    db.docUpdate.count({ where: { docName: projectDoc } }),
    db.docSnapshot.count({ where: { docName: projectDoc } }),
  ]);
  if (!legacyFile || rows > 0 || snapshots > 0) return;
  const project = await db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { ownerId: true, createdAt: true },
  });
  // Deterministic content and client id: if two page loads race, both rows hold the same
  // operation and Yjs applies it once.
  const doc = new Y.Doc();
  doc.clientID = 1;
  doc.getMap(FILES_MAP).set(projectId, {
    path: "main.ts",
    isDir: false,
    createdBy: project.ownerId,
    createdAt: project.createdAt.getTime(),
  } satisfies FileEntry);
  await db.docUpdate.create({
    data: { docName: projectDoc, update: Buffer.from(Y.encodeStateAsUpdate(doc)) },
  });
}

export async function listProjects(db: PrismaClient, userId: string) {
  const memberships = await db.projectMember.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: {
      role: true,
      project: {
        select: { id: true, name: true, createdAt: true, _count: { select: { members: true } } },
      },
    },
  });
  return memberships.map((m) => ({
    id: m.project.id,
    name: m.project.name,
    role: m.role,
    members: m.project._count.members,
    createdAt: m.project.createdAt,
  }));
}

export async function getProjectForMember(db: PrismaClient, projectId: string, userId: string) {
  const role = await requireMember(db, projectId, userId);
  const project = await db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { id: true, name: true, ownerId: true },
  });
  return { ...project, role };
}

export async function listMembers(db: PrismaClient, projectId: string, userId: string) {
  await requireMember(db, projectId, userId);
  return db.projectMember.findMany({
    where: { projectId },
    orderBy: { createdAt: "asc" },
    select: {
      role: true,
      user: { select: { id: true, name: true, avatarUrl: true, color: true } },
    },
  });
}

// ---------- members ----------

export async function changeRole(
  db: PrismaClient,
  projectId: string,
  actorId: string,
  targetId: string,
  role: "EDITOR" | "VIEWER",
) {
  await requireOwner(db, projectId, actorId);
  const target = await requireMember(db, projectId, targetId);
  if (target === "OWNER") throw new HttpError(400, "The owner's role can't be changed");
  await db.projectMember.update({
    where: { projectId_userId: { projectId, userId: targetId } },
    data: { role },
  });
}

/** Owners remove others; anyone but the owner may remove themselves (leave). */
export async function removeMember(
  db: PrismaClient,
  projectId: string,
  actorId: string,
  targetId: string,
) {
  const actorRole = await requireMember(db, projectId, actorId);
  if (actorId !== targetId && actorRole !== "OWNER") throw forbidden();
  const target = await requireMember(db, projectId, targetId);
  if (target === "OWNER") throw new HttpError(400, "The owner can't be removed");
  await db.projectMember.delete({ where: { projectId_userId: { projectId, userId: targetId } } });
}

// ---------- invites ----------

export async function createInvite(
  db: PrismaClient,
  projectId: string,
  actorId: string,
  input: { role: "EDITOR" | "VIEWER"; expiresInDays: number; maxUses: number | null },
) {
  await requireOwner(db, projectId, actorId);
  return db.invite.create({
    data: {
      // 192 bits of randomness: unguessable, URL-safe.
      token: randomBytes(24).toString("base64url"),
      projectId,
      role: input.role,
      expiresAt: new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000),
      maxUses: input.maxUses,
    },
    select: { token: true, role: true, expiresAt: true, maxUses: true, uses: true },
  });
}

export async function listInvites(db: PrismaClient, projectId: string, actorId: string) {
  await requireOwner(db, projectId, actorId);
  return db.invite.findMany({
    where: { projectId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { token: true, role: true, expiresAt: true, maxUses: true, uses: true },
  });
}

export async function revokeInvite(
  db: PrismaClient,
  projectId: string,
  actorId: string,
  token: string,
) {
  await requireOwner(db, projectId, actorId);
  const { count } = await db.invite.updateMany({
    where: { token, projectId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw notFound();
}

/** What an invite page shows before accepting. Null if the invite can't be used. */
export async function describeInvite(db: PrismaClient, token: string) {
  const invite = await db.invite.findUnique({
    where: { token },
    select: {
      role: true,
      expiresAt: true,
      maxUses: true,
      uses: true,
      revokedAt: true,
      project: { select: { id: true, name: true } },
    },
  });
  if (!invite || !isUsable(invite)) return null;
  return { role: invite.role, project: invite.project };
}

function isUsable(invite: {
  expiresAt: Date;
  maxUses: number | null;
  uses: number;
  revokedAt: Date | null;
}) {
  return (
    invite.revokedAt === null &&
    invite.expiresAt > new Date() &&
    (invite.maxUses === null || invite.uses < invite.maxUses)
  );
}

/**
 * Accepting is one transaction. The use counter is incremented with a conditional update
 * (uses < maxUses), so two people racing for the last use can't both get in. Existing
 * members keep their role (an invite never demotes anyone) and don't consume a use.
 */
export async function acceptInvite(db: PrismaClient, token: string, userId: string) {
  return db.$transaction(async (tx) => {
    const invite = await tx.invite.findUnique({ where: { token } });
    if (!invite || !isUsable(invite)) throw new HttpError(410, "This invite is no longer valid");

    const existing = await tx.projectMember.findUnique({
      where: { projectId_userId: { projectId: invite.projectId, userId } },
    });
    if (existing) return { projectId: invite.projectId, role: existing.role, joined: false };

    const claimed = await tx.invite.updateMany({
      where: {
        token,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        ...(invite.maxUses === null ? {} : { uses: { lt: invite.maxUses } }),
      },
      data: { uses: { increment: 1 } },
    });
    if (claimed.count === 0) throw new HttpError(410, "This invite is no longer valid");

    await tx.projectMember.create({
      data: { projectId: invite.projectId, userId, role: invite.role },
    });
    return { projectId: invite.projectId, role: invite.role, joined: true };
  });
}

// ---------- WebSocket tokens ----------

/**
 * Issues the 5-minute token the editor sends to the sync server. Only members get one;
 * the sync server still re-checks membership and reads the role itself.
 */
export async function issueSyncToken(
  db: PrismaClient,
  projectId: string,
  userId: string,
  secret: string,
) {
  const role = await requireMember(db, projectId, userId);
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, name: true, avatarUrl: true, color: true },
  });
  const identity: AwarenessUser = {
    id: user.id,
    name: user.name,
    avatarUrl: user.avatarUrl ?? "",
    color: user.color,
  };
  const token = await signSyncToken({ sub: user.id, pid: projectId, user: identity }, secret);
  return { token, role, user: identity };
}
