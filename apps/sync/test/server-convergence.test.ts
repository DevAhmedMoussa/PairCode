import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { startSyncServer, type SyncServer } from "../src/server.js";
import { connectClient, uniqueRoom, waitFor, waitForSynced } from "./helpers.js";

/**
 * Same convergence property, but end to end: 3 real y-websocket clients type concurrently
 * through the real server over real sockets. Fewer runs, because each one uses the network.
 */
let server: SyncServer;
beforeAll(async () => {
  server = await startSyncServer({ port: 0, host: "127.0.0.1", instanceId: "conv" });
});
afterAll(async () => {
  await server.close();
});

type Op = { client: number; at: number; insert: string; del: number };
const opArb = fc.record({
  client: fc.integer({ min: 0, max: 2 }),
  at: fc.double({ min: 0, max: 1, noNaN: true }),
  insert: fc.string({ maxLength: 4 }),
  del: fc.integer({ min: 0, max: 3 }),
});

describe("convergence through the sync server", () => {
  it("3 clients editing concurrently end with identical text", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops: Op[]) => {
        const room = uniqueRoom();
        const clients = [0, 1, 2].map(() => connectClient(server.port, room));
        try {
          await Promise.all(clients.map(waitForSynced));
          // Fire all edits without waiting for the network, so they really are concurrent.
          for (const op of ops) {
            const text = clients[op.client]!.text;
            const at = Math.floor(op.at * text.length);
            if (op.del > 0 && at < text.length) text.delete(at, Math.min(op.del, text.length - at));
            if (op.insert) text.insert(at, op.insert);
          }
          const read = () => clients.map((c) => c.text.toString());
          await waitFor(() => new Set(read()).size === 1, { timeoutMs: 5000 });
          // The server's own replica must agree as well.
          expect(server.rooms.get(room)!.doc.getText("content").toString()).toBe(read()[0]);
        } finally {
          clients.forEach((c) => c.destroy());
        }
      }),
      { numRuns: 25 },
    );
  });
});
