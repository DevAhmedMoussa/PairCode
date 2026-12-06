import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate } from "y-protocols/awareness";
import { guardAwarenessUpdate } from "../src/awareness-guard.js";

const real = { id: "a", name: "Ana", avatarUrl: "", color: "#e11d48" };

function updateFrom(state: Record<string, unknown> | null): {
  update: Uint8Array;
  clientId: number;
} {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.setLocalState(state);
  return {
    update: encodeAwarenessUpdate(awareness, [doc.clientID]),
    clientId: doc.clientID,
  };
}

function decode(update: Uint8Array): Map<number, unknown> {
  const target = new Awareness(new Y.Doc());
  applyAwarenessUpdate(target, update, null);
  return target.getStates();
}

describe("guardAwarenessUpdate", () => {
  it("overwrites the claimed user with the verified one, keeping other fields", () => {
    const { update, clientId } = updateFrom({
      user: { id: "b", name: "Not Ana", avatarUrl: "", color: "#000" },
      activeFileId: "f1",
    });
    const guarded = guardAwarenessUpdate(update, real, () => false)!;
    expect(decode(guarded).get(clientId)).toEqual({ user: real, activeFileId: "f1" });
  });

  it("drops entries for client ids owned by another connection", () => {
    const { update } = updateFrom({ activeFileId: "f1" });
    expect(guardAwarenessUpdate(update, real, () => true)).toBeNull();
  });

  it("keeps null states (a client leaving)", () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalState({ x: 1 });
    awareness.setLocalState(null);
    const update = encodeAwarenessUpdate(awareness, [doc.clientID]);
    expect(guardAwarenessUpdate(update, real, () => false)).not.toBeNull();
  });

  it("throws on non-object states and malformed bytes", () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalState("a string" as unknown as Record<string, unknown>);
    expect(() =>
      guardAwarenessUpdate(encodeAwarenessUpdate(awareness, [doc.clientID]), real, () => false),
    ).toThrow();
    expect(() => guardAwarenessUpdate(new Uint8Array([5, 1]), real, () => false)).toThrow();
  });
});
