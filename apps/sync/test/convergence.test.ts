import { describe, expect, it } from "vitest";
import fc from "fast-check";
import * as Y from "yjs";

/**
 * Property: 3 replicas make random concurrent inserts and deletes, and every update is
 * delivered to every other replica in a random order, at random times (interleaved with
 * further edits), with random duplicates. Afterwards all replicas hold identical text.
 *
 * This is the CRDT guarantee the whole product rests on, checked over 1,000 random cases.
 */

const REPLICAS = 3;

type Edit =
  | { kind: "insert"; replica: number; at: number; text: string }
  | { kind: "delete"; replica: number; at: number; length: number };
type Step = Edit | { kind: "deliver"; pick: number } | { kind: "duplicate"; pick: number };

const replica = fc.integer({ min: 0, max: REPLICAS - 1 });
/** Positions are fractions of the current length so they are always valid. */
const fraction = fc.double({ min: 0, max: 1, noNaN: true });

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("insert" as const),
      replica,
      at: fraction,
      text: fc.string({ minLength: 1, maxLength: 5 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("delete" as const),
      replica,
      at: fraction,
      length: fc.integer({ min: 1, max: 4 }),
    }),
  },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("deliver" as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("duplicate" as const), pick: fc.nat() }) },
);

type InFlight = { to: number; update: Uint8Array };

function simulate(steps: Step[], finalOrder: number[]): Y.Doc[] {
  const docs = Array.from({ length: REPLICAS }, () => new Y.Doc());
  const network: InFlight[] = [];

  // Every local change is "sent" to the other replicas; remote ones are not re-broadcast.
  docs.forEach((doc, from) => {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      for (let to = 0; to < REPLICAS; to++) if (to !== from) network.push({ to, update });
    });
  });

  const deliver = (index: number, keep: boolean) => {
    const message = keep ? network[index] : network.splice(index, 1)[0];
    if (message) Y.applyUpdate(docs[message.to]!, message.update, "remote");
  };

  for (const step of steps) {
    if (step.kind === "insert") {
      const text = docs[step.replica]!.getText("content");
      text.insert(Math.floor(step.at * text.length), step.text);
    } else if (step.kind === "delete") {
      const text = docs[step.replica]!.getText("content");
      if (text.length === 0) continue;
      const at = Math.min(Math.floor(step.at * text.length), text.length - 1);
      text.delete(at, Math.min(step.length, text.length - at));
    } else if (network.length > 0) {
      // deliver = take a random message off the network; duplicate = deliver a copy, keep original
      deliver(step.pick % network.length, step.kind === "duplicate");
    }
  }

  // Flush whatever is still in flight, in a random order.
  let i = 0;
  while (network.length > 0) {
    deliver((finalOrder[i % Math.max(finalOrder.length, 1)] ?? 0) % network.length, false);
    i++;
  }
  return docs;
}

describe("CRDT convergence (property-based)", () => {
  it("all replicas converge to identical text: 1,000 random scenarios", () => {
    fc.assert(
      fc.property(
        fc.array(stepArb, { maxLength: 60 }),
        fc.array(fc.nat(), { minLength: 1, maxLength: 20 }),
        (steps, finalOrder) => {
          const docs = simulate(steps, finalOrder);
          const texts = docs.map((d) => d.getText("content").toString());
          expect(texts[1]).toBe(texts[0]);
          expect(texts[2]).toBe(texts[0]);
          // Same text is not enough on its own: the full CRDT state must match too.
          const sv0 = Y.encodeStateVector(docs[0]!);
          for (const d of docs.slice(1)) expect(Y.encodeStateVector(d)).toEqual(sv0);
          docs.forEach((d) => d.destroy());
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("never loses inserted characters when nobody deletes", () => {
    const insertsOnly = stepArb.filter((s) => s.kind !== "delete");
    fc.assert(
      fc.property(
        fc.array(insertsOnly, { maxLength: 60 }),
        fc.array(fc.nat(), { minLength: 1 }),
        (steps, finalOrder) => {
          const docs = simulate(steps, finalOrder);
          const inserted = steps.reduce((n, s) => (s.kind === "insert" ? n + s.text.length : n), 0);
          for (const d of docs) expect(d.getText("content").length).toBe(inserted);
          docs.forEach((d) => d.destroy());
        },
      ),
      { numRuns: 300 },
    );
  });
});
