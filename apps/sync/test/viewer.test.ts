import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import { CLOSE_CODES, MessageType, SyncStep } from "@paircode/protocol";
import { MAX_VIEWER_VIOLATIONS } from "../src/rooms.js";
import { wouldChange } from "../src/viewer-guard.js";
import { rawSocket, startTestEnv, type TestEnv, waitFor, waitForSynced } from "./helpers.js";

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

function syncMessage(write: (encoder: encoding.Encoder) => void): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MessageType.sync);
  write(encoder);
  return encoding.toUint8Array(encoder);
}

/** An update that inserts `text`, as a malicious modified client would send it. */
function craftedInsert(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText("content").insert(0, text);
  return Y.encodeStateAsUpdate(doc);
}

describe("viewers cannot edit, even with a modified client", () => {
  it("drops crafted updates and closes the socket after repeated attempts", async () => {
    env = await startTestEnv();
    const room = env.room();
    const editor = env.client(room, await env.token("editor", "EDITOR"));
    await waitForSynced(editor);
    editor.text.insert(0, "original");
    const e = env;
    await waitFor(() => e.server.rooms.get(room)?.doc.getText("content").toString() === "original");

    // A hand-written client: no Yjs provider, no read-only editor, just bytes.
    const { ws, closed } = rawSocket(
      env.server.port,
      `${room}?token=${await env.token("viewer", "VIEWER")}`,
    );
    await new Promise((r) => ws.once("open", r));
    for (let i = 0; i < MAX_VIEWER_VIOLATIONS; i++) {
      // Alternate between the two sync steps that can carry document changes.
      const step = i % 2 === 0 ? SyncStep.update : SyncStep.step2;
      ws.send(
        syncMessage((enc) => {
          encoding.writeVarUint(enc, step);
          encoding.writeVarUint8Array(enc, craftedInsert(`hacked ${i}`));
        }),
      );
    }

    expect(await closed).toBe(CLOSE_CODES.forbidden);
    expect(env.server.rooms.get(room)!.doc.getText("content").toString()).toBe("original");
    expect(editor.text.toString()).toBe("original");
  });

  it("lets a viewer with a normal client sync, see edits and share presence", async () => {
    env = await startTestEnv();
    const room = env.room();
    const editor = env.client(room, await env.token("editor", "EDITOR"));
    await waitForSynced(editor);
    editor.text.insert(0, "hello");
    editor.text.delete(0, 1); // gives the doc a delete set, as real docs have

    const viewer = env.client(room, await env.token("viewer", "VIEWER"));
    await waitForSynced(viewer);
    await waitFor(() => viewer.text.toString() === "ello");

    // The viewer's handshake step 2 (which carries its whole delete set) is not a violation:
    // the connection stays open and keeps receiving edits.
    editor.text.insert(4, "!");
    await waitFor(() => viewer.text.toString() === "ello!");
    expect(viewer.provider.wsconnected).toBe(true);

    viewer.provider.awareness.setLocalStateField("activeFileId", "f");
    await waitFor(() => editor.provider.awareness.getStates().has(viewer.doc.clientID));
  });

  it("a viewer typing through a normal client changes nothing on the server or for others", async () => {
    env = await startTestEnv();
    const room = env.room();
    const editor = env.client(room, await env.token("editor", "EDITOR"));
    const viewer = env.client(room, await env.token("viewer", "VIEWER"));
    await Promise.all([waitForSynced(editor), waitForSynced(viewer)]);
    viewer.text.insert(0, "nope");
    await new Promise((r) => setTimeout(r, 150));
    expect(env.server.rooms.get(room)!.doc.getText("content").toString()).toBe("");
    expect(editor.text.toString()).toBe("");
  });

  it("closes a normal client that keeps editing (each later update starts past clock 0)", async () => {
    // Regression: found in the browser. Only the first update from a client starts at clock
    // 0; later ones depend on structs the server never accepted, and must still count.
    env = await startTestEnv();
    const room = env.room();
    const viewer = env.client(room, await env.token("viewer", "VIEWER"));
    await waitForSynced(viewer);
    let closeCode: number | undefined;
    viewer.provider.on("connection-close", (event) => {
      closeCode ??= event?.code;
    });
    for (let i = 0; i < MAX_VIEWER_VIOLATIONS; i++) {
      viewer.text.insert(0, `hack${i} `);
      await new Promise((r) => setTimeout(r, 30));
    }
    await waitFor(() => closeCode !== undefined);
    expect(closeCode).toBe(CLOSE_CODES.forbidden);
    expect(env.server.rooms.get(room)?.doc.getText("content").toString() ?? "").toBe("");
  });
});

describe("wouldChange", () => {
  function docWith(text: string, deleteFirst = false): Y.Doc {
    const d = new Y.Doc();
    d.getText("content").insert(0, text);
    if (deleteFirst) d.getText("content").delete(0, 1);
    return d;
  }

  it("is false for an update the server already has (including its delete set)", () => {
    const server = docWith("hello", true);
    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(server));
    const step2 = Y.encodeStateAsUpdate(replica, Y.encodeStateVector(server));
    expect(wouldChange(server, step2)).toBe(false);
  });

  it("is true for new inserts and for new deletions", () => {
    const server = docWith("hello");
    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(server));
    const sv = Y.encodeStateVector(server);

    replica.getText("content").delete(0, 2);
    expect(wouldChange(server, Y.encodeStateAsUpdate(replica, sv))).toBe(true);
    expect(server.getText("content").toString()).toBe("hello"); // never touched

    expect(wouldChange(server, craftedInsert("x"))).toBe(true);
  });

  it("is true for an incremental update whose earlier structs the server never got", () => {
    const server = docWith("hello");
    const viewer = new Y.Doc();
    Y.applyUpdate(viewer, Y.encodeStateAsUpdate(server));
    viewer.getText("content").insert(0, "first "); // refused, never applied on the server
    const sv = Y.encodeStateVector(viewer);
    viewer.getText("content").insert(0, "second ");
    const second = Y.encodeStateAsUpdate(viewer, sv); // starts at the viewer's clock 6
    expect(wouldChange(server, second)).toBe(true);
  });
});
