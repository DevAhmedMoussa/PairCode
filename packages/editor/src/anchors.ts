import * as Y from "yjs";

/**
 * Comment anchors (spec Phase 5: "a comment stays on the right line after 50 lines are
 * inserted above it").
 *
 * A line number is a position, and positions change whenever someone types above. So a
 * comment stores a Yjs *relative position* instead: "just before the character with id
 * (clientID, clock)", the first character of the commented line. That character keeps its
 * id forever, so wherever it moves, resolving the anchor finds its current line.
 *
 * If the anchored character is deleted, Yjs resolves the anchor to where it used to be:
 * the comment lands on the neighbouring line instead of disappearing.
 */

/** Index of the first character of `line` (1-based), clamped to the text. */
export function lineStartIndex(content: string, line: number): number {
  let index = 0;
  for (let current = 1; current < line; current++) {
    const next = content.indexOf("\n", index);
    if (next === -1) return index;
    index = next + 1;
  }
  return index;
}

/** 1-based line of a character index. */
export function lineAtIndex(content: string, index: number): number {
  let line = 1;
  for (let i = content.indexOf("\n"); i !== -1 && i < index; i = content.indexOf("\n", i + 1)) {
    line += 1;
  }
  return line;
}

/** Encodes an anchor for the start of `line`, for storing with a comment. */
export function anchorLine(text: Y.Text, line: number): Uint8Array {
  const index = lineStartIndex(text.toString(), line);
  // assoc 0: stick to the character *after* the position, i.e. the line's first character.
  return Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index, 0));
}

/**
 * Current line of a stored anchor, or null if it can't be resolved in this document
 * (malformed, or it belongs to another document).
 */
export function resolveAnchorLine(text: Y.Text, anchor: Uint8Array): number | null {
  const doc = text.doc;
  if (!doc) return null;
  let position: Y.AbsolutePosition | null;
  try {
    position = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(anchor), doc);
  } catch {
    return null;
  }
  if (!position || position.type !== text) return null;
  return lineAtIndex(text.toString(), position.index);
}
