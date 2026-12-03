/**
 * Room naming. A room name is always the name of the Yjs document it carries:
 *   project:{projectId}  -> the project's file-tree document
 *   file:{fileId}        -> one file's content document
 */

export type RoomKind = "project" | "file";

export type ParsedRoom = { kind: RoomKind; id: string };

/** IDs are cuid-style: letters, digits, '_' and '-', 1..64 chars. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidId(id: string): boolean {
  return ID_PATTERN.test(id);
}

function assertValidId(id: string): void {
  if (!isValidId(id)) {
    throw new Error(`Invalid room id: ${JSON.stringify(id)}`);
  }
}

export function projectRoom(projectId: string): `project:${string}` {
  assertValidId(projectId);
  return `project:${projectId}`;
}

export function fileRoom(fileId: string): `file:${string}` {
  assertValidId(fileId);
  return `file:${fileId}`;
}

/** Parses a room name, returning null for anything malformed (never throws on client input). */
export function parseRoom(name: string): ParsedRoom | null {
  const sep = name.indexOf(":");
  if (sep === -1) return null;
  const kind = name.slice(0, sep);
  const id = name.slice(sep + 1);
  if ((kind !== "project" && kind !== "file") || !isValidId(id)) return null;
  return { kind, id };
}
