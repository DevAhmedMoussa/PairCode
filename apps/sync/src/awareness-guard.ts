import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { AwarenessUser } from "@paircode/protocol";

/**
 * Rewrites an incoming awareness update so a client can only speak for itself:
 *   - entries for clientIDs already owned by *another* connection are dropped
 *     (no removing or moving someone else's cursor), and
 *   - every non-null state gets `user` replaced by the identity from the verified token
 *     (no impersonating a teammate's name or colour).
 *
 * Awareness update format (y-protocols): varUint(count), then per entry:
 *   varUint(clientID), varUint(clock), varString(JSON state or "null")
 *
 * Returns null if nothing is left to apply. Throws on malformed input.
 */
export function guardAwarenessUpdate(
  update: Uint8Array,
  user: AwarenessUser,
  ownedByOther: (clientId: number) => boolean,
): Uint8Array | null {
  const decoder = decoding.createDecoder(update);
  const encoder = encoding.createEncoder();
  const count = decoding.readVarUint(decoder);
  const kept: Array<{ clientId: number; clock: number; json: string }> = [];

  for (let i = 0; i < count; i++) {
    const clientId = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    const raw = decoding.readVarString(decoder);
    if (ownedByOther(clientId)) continue;

    const state: unknown = JSON.parse(raw);
    let json = "null";
    if (state !== null) {
      if (typeof state !== "object" || Array.isArray(state)) throw new Error("bad awareness state");
      json = JSON.stringify({ ...state, user });
    }
    kept.push({ clientId, clock, json });
  }

  if (kept.length === 0) return null;
  encoding.writeVarUint(encoder, kept.length);
  for (const { clientId, clock, json } of kept) {
    encoding.writeVarUint(encoder, clientId);
    encoding.writeVarUint(encoder, clock);
    encoding.writeVarString(encoder, json);
  }
  return encoding.toUint8Array(encoder);
}
