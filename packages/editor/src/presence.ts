import type { Awareness } from "@paircode/protocol";
import { readRemoteUser } from "./cursors.js";

/**
 * Presence, read from the project room's awareness. Awareness comes from other clients, so
 * every field is checked before use (the server only vouches for `user`).
 */
export type Presence = {
  clientId: number;
  user: Awareness["user"];
  activeFileId: string | null;
  viewport: Awareness["viewport"];
  following: string | null;
  typingUntil: number | null;
  /** When this client's awareness last changed, by our clock (y-protocols meta). */
  lastSeen: number;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function readViewport(v: unknown): Awareness["viewport"] {
  if (!isRecord(v)) return null;
  const { firstLine, lastLine } = v;
  if (typeof firstLine !== "number" || typeof lastLine !== "number") return null;
  if (!Number.isInteger(firstLine) || !Number.isInteger(lastLine)) return null;
  if (firstLine < 1 || lastLine < firstLine || lastLine - firstLine > 10_000) return null;
  return { firstLine, lastLine };
}

export function readPresence(clientId: number, state: unknown, lastSeen = 0): Presence | null {
  const user = readRemoteUser(state);
  if (!user || !isRecord(state)) return null;
  const str = (v: unknown) => (typeof v === "string" && v.length <= 64 ? v : null);
  return {
    clientId,
    user,
    activeFileId: str(state.activeFileId),
    viewport: readViewport(state.viewport),
    following: str(state.following),
    typingUntil: typeof state.typingUntil === "number" ? state.typingUntil : null,
    lastSeen,
  };
}

/** All valid presences. `meta` is awareness.meta (clientId -> { lastUpdated }). */
export function readAllPresence(
  states: Map<number, unknown>,
  meta?: Map<number, { lastUpdated: number }>,
): Presence[] {
  const out: Presence[] = [];
  for (const [clientId, state] of states) {
    const p = readPresence(clientId, state, meta?.get(clientId)?.lastUpdated ?? 0);
    if (p) out.push(p);
  }
  return out;
}

/** How long a typing flag may claim to last; guards against a far-future (or skewed) value. */
export const TYPING_MAX_MS = 5_000;

export function isTyping(p: Presence, now: number): boolean {
  return p.typingUntil !== null && p.typingUntil > now && p.typingUntil - now <= TYPING_MAX_MS;
}

/**
 * The client to follow for `userId`. Someone with two tabs open has two clients; follow the
 * one they used most recently (it is where their attention is).
 */
export function pickFollowee(presences: Presence[], userId: string): Presence | null {
  let best: Presence | null = null;
  for (const p of presences) {
    if (p.user.id !== userId) continue;
    if (!best || p.lastSeen > best.lastSeen) best = p;
  }
  return best;
}

/** One row per person for the presence bar (their most recent client), self first. */
export function peopleInRoom(presences: Presence[], selfUserId: string): Presence[] {
  const byUser = new Map<string, Presence>();
  for (const p of presences) {
    const seen = byUser.get(p.user.id);
    if (!seen || p.lastSeen > seen.lastSeen) byUser.set(p.user.id, p);
  }
  return [...byUser.values()].sort(
    (a, b) =>
      Number(b.user.id === selfUserId) - Number(a.user.id === selfUserId) ||
      a.user.name.localeCompare(b.user.name),
  );
}
