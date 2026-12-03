import * as Y from "yjs";
import type { Awareness, AwarenessUser } from "@paircode/protocol";

/** What travels in awareness: relative positions serialised as JSON. */
export type WireCursor = NonNullable<Awareness["cursor"]>;

export type RemoteCursor = {
  clientId: number;
  user: AwarenessUser;
  /** Absolute offsets in the local copy of the text, recomputed after every edit. */
  anchor: number;
  head: number;
};

/**
 * Converts absolute offsets to Yjs relative positions. A relative position names the
 * character it sits next to (by its unique CRDT id), not an index, so it stays attached
 * to the right character while other people insert or delete text before it.
 */
export function toWireCursor(text: Y.Text, anchor: number, head: number): WireCursor {
  return {
    anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, anchor)),
    head: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, head)),
  } as WireCursor;
}

/** Back to absolute offsets in this replica; null if the positions don't belong to `text`. */
export function resolveWireCursor(
  doc: Y.Doc,
  text: Y.Text,
  cursor: WireCursor,
): { anchor: number; head: number } | null {
  try {
    const anchor = Y.createAbsolutePositionFromRelativePosition(
      Y.createRelativePositionFromJSON(cursor.anchor),
      doc,
    );
    const head = Y.createAbsolutePositionFromRelativePosition(
      Y.createRelativePositionFromJSON(cursor.head),
      doc,
    );
    if (!anchor || !head || anchor.type !== text || head.type !== text) return null;
    return { anchor: anchor.index, head: head.index };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Awareness comes from other clients, so it is untrusted: check its shape before use. */
export function readRemoteUser(state: unknown): AwarenessUser | null {
  if (!isRecord(state) || !isRecord(state.user)) return null;
  const { id, name, avatarUrl, color } = state.user;
  if (typeof id !== "string" || typeof name !== "string" || typeof color !== "string") return null;
  return { id, name, color, avatarUrl: typeof avatarUrl === "string" ? avatarUrl : "" };
}

function readWireCursor(state: Record<string, unknown>): WireCursor | null {
  const cursor = state.cursor;
  if (!isRecord(cursor) || !isRecord(cursor.anchor) || !isRecord(cursor.head)) return null;
  return cursor as unknown as WireCursor;
}

/** Every other client's cursor in this document, as absolute offsets. */
export function collectRemoteCursors(
  states: Map<number, unknown>,
  localClientId: number,
  doc: Y.Doc,
  text: Y.Text,
  fileId: string,
): RemoteCursor[] {
  const result: RemoteCursor[] = [];
  for (const [clientId, state] of states) {
    if (clientId === localClientId || !isRecord(state)) continue;
    if (state.activeFileId !== fileId) continue;
    const user = readRemoteUser(state);
    const wire = readWireCursor(state);
    if (!user || !wire) continue;
    const resolved = resolveWireCursor(doc, text, wire);
    if (resolved) result.push({ clientId, user, ...resolved });
  }
  return result;
}

const SAFE_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const FALLBACK_COLOR = "#64748b";

export function safeColor(color: string): string {
  return SAFE_COLOR.test(color) ? color : FALLBACK_COLOR;
}

/**
 * Encodes any string as a CSS string literal. Names are user-controlled (GitHub names from
 * Phase 2), so every character outside a small safe set becomes a CSS escape: no way to
 * close the string or the rule and inject styles.
 */
export function cssString(value: string): string {
  let out = '"';
  for (const ch of value.slice(0, 40)) {
    out += /^[A-Za-z0-9 _.-]$/.test(ch) ? ch : `\\${(ch.codePointAt(0) ?? 0).toString(16)} `;
  }
  return `${out}"`;
}

/** Per-client CSS rules: selection tint, caret colour and the floating name label. */
export function cursorCss(cursors: RemoteCursor[]): string {
  return cursors
    .filter((c) => Number.isSafeInteger(c.clientId))
    .map(({ clientId: id, user }) => {
      const color = safeColor(user.color);
      return [
        `.pc-selection-${id} { background-color: ${color}33; }`,
        `.pc-caret-${id} { border-left-color: ${color}; }`,
        `.pc-caret-${id}::after { content: ${cssString(user.name)}; background-color: ${color}; }`,
      ].join("\n");
    })
    .join("\n");
}
