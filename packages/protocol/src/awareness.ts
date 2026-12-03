import type { RelativePosition } from "yjs";

/** A user's identity as shown to others (name label, avatar, cursor colour). */
export type AwarenessUser = {
  id: string;
  name: string;
  avatarUrl: string;
  color: string;
};

/**
 * Per-client ephemeral state on the project room's awareness channel.
 * Never persisted. Matches docs/SPEC.md "Awareness state".
 */
export type Awareness = {
  user: AwarenessUser;
  activeFileId: string | null;
  /** Yjs relative positions so the cursor stays on the right character while others type. */
  cursor: { anchor: RelativePosition; head: RelativePosition } | null;
  viewport: { firstLine: number; lastLine: number } | null;
  /** userId being followed */
  following: string | null;
  /** epoch ms */
  typingUntil: number | null;
};

export type Role = "OWNER" | "EDITOR" | "VIEWER";

/** Roles allowed to send document updates. Viewers may only send awareness. */
export function canEdit(role: Role): boolean {
  return role === "OWNER" || role === "EDITOR";
}
