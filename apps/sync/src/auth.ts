import { verifySyncToken, type AwarenessUser, type Role } from "@paircode/protocol";
import { CLOSE_CODES } from "@paircode/protocol";

/** What the sync server needs to know from Postgres to authorise a room join. */
export interface AccessStore {
  /** The project that owns this document, or null if the document doesn't exist. */
  documentProject(docName: string): Promise<string | null>;
  /** The user's current role in the project, or null if they aren't a member. */
  memberRole(projectId: string, userId: string): Promise<Role | null>;
}

export type AuthOk = { ok: true; user: AwarenessUser; role: Role; projectId: string };
export type AuthFailure = {
  ok: false;
  code: typeof CLOSE_CODES.unauthorized | typeof CLOSE_CODES.forbidden;
  reason: string;
};
export type AuthResult = AuthOk | AuthFailure;

export type Authorizer = (docName: string, token: string | null) => Promise<AuthResult>;

/**
 * Every room join goes through here:
 *   1. the token is valid (signature, expiry, issuer, audience)   -> else 4001
 *   2. the document exists and belongs to the token's project      -> else 4003
 *   3. the user is *currently* a member; the role comes from the DB -> else 4003
 * Never trust the client: the token says who you are, Postgres says what you may do.
 */
export function createAuthorizer(secret: string, access: AccessStore): Authorizer {
  return async (docName, token) => {
    if (!token) return { ok: false, code: CLOSE_CODES.unauthorized, reason: "missing token" };
    const verified = await verifySyncToken(token, secret);
    if (!verified.ok) {
      return { ok: false, code: CLOSE_CODES.unauthorized, reason: `token ${verified.reason}` };
    }
    const { sub, pid, user } = verified.claims;

    const owner = await access.documentProject(docName);
    if (owner === null || owner !== pid) {
      return { ok: false, code: CLOSE_CODES.forbidden, reason: "no such document in project" };
    }
    const role = await access.memberRole(pid, sub);
    if (!role) return { ok: false, code: CLOSE_CODES.forbidden, reason: "not a project member" };

    return { ok: true, user, role, projectId: pid };
  };
}

/** In-memory AccessStore for tests. */
export class MemoryAccessStore implements AccessStore {
  readonly documents = new Map<string, string>();
  readonly members = new Map<string, Role>();

  addDocument(docName: string, projectId: string): this {
    this.documents.set(docName, projectId);
    return this;
  }
  setRole(projectId: string, userId: string, role: Role | null): this {
    const key = `${projectId}/${userId}`;
    if (role) this.members.set(key, role);
    else this.members.delete(key);
    return this;
  }
  async documentProject(docName: string): Promise<string | null> {
    return this.documents.get(docName) ?? null;
  }
  async memberRole(projectId: string, userId: string): Promise<Role | null> {
    return this.members.get(`${projectId}/${userId}`) ?? null;
  }
}
