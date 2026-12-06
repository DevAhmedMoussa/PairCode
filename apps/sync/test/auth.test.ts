import { afterEach, describe, expect, it } from "vitest";
import { CLOSE_CODES, signSyncToken } from "@paircode/protocol";
import {
  PROJECT,
  SECRET,
  rawSocket,
  startTestEnv,
  type TestEnv,
  waitFor,
  waitForSynced,
} from "./helpers.js";

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

const user = { id: "u1", name: "Ana", avatarUrl: "", color: "#e11d48" };

async function closeCodeFor(e: TestEnv, path: string): Promise<number> {
  return rawSocket(e.server.port, path).closed;
}

describe("WebSocket authentication", () => {
  it("rejects a missing token with 4001", async () => {
    env = await startTestEnv();
    expect(await closeCodeFor(env, env.room())).toBe(CLOSE_CODES.unauthorized);
  });

  it("rejects a token signed with the wrong secret with 4001", async () => {
    env = await startTestEnv();
    const forged = await signSyncToken({ sub: "u1", pid: PROJECT, user }, "z".repeat(40));
    env.access.setRole(PROJECT, "u1", "OWNER");
    expect(await closeCodeFor(env, `${env.room()}?token=${forged}`)).toBe(CLOSE_CODES.unauthorized);
  });

  it("rejects an expired token with 4001", async () => {
    env = await startTestEnv();
    const expired = await signSyncToken({ sub: "u1", pid: PROJECT, user }, SECRET, -5);
    env.access.setRole(PROJECT, "u1", "OWNER");
    expect(await closeCodeFor(env, `${env.room()}?token=${expired}`)).toBe(
      CLOSE_CODES.unauthorized,
    );
  });

  it("rejects a document that doesn't exist with 4003", async () => {
    env = await startTestEnv();
    const token = await env.token("u1");
    expect(await closeCodeFor(env, `file:does_not_exist?token=${token}`)).toBe(
      CLOSE_CODES.forbidden,
    );
  });

  it("rejects a document from another project with 4003", async () => {
    env = await startTestEnv();
    const room = env.room(); // belongs to PROJECT
    const otherProjectToken = await env.token("u1", "OWNER", "other-project");
    expect(await closeCodeFor(env, `${room}?token=${otherProjectToken}`)).toBe(
      CLOSE_CODES.forbidden,
    );
  });

  it("rejects a valid token for a user who is not a member with 4003", async () => {
    env = await startTestEnv();
    const token = await env.token("u1");
    env.access.setRole(PROJECT, "u1", null); // removed after the token was issued
    expect(await closeCodeFor(env, `${env.room()}?token=${token}`)).toBe(CLOSE_CODES.forbidden);
  });

  it("uses the current role from the store, not a role from when the token was issued", async () => {
    env = await startTestEnv();
    const room = env.room();
    const token = await env.token("u1", "EDITOR");
    env.access.setRole(PROJECT, "u1", "VIEWER"); // demoted after the token was issued

    const c = env.client(room, token);
    await waitForSynced(c);
    c.text.insert(0, "should not stick");
    await new Promise((r) => setTimeout(r, 100));
    expect(env.server.rooms.get(room)!.doc.getText("content").toString()).toBe("");
  });

  it("accepts a member and lets them edit", async () => {
    env = await startTestEnv();
    const room = env.room();
    const c = env.client(room, await env.token("u1", "EDITOR"));
    await waitForSynced(c);
    c.text.insert(0, "hi");
    const e = env;
    await waitFor(() => e.server.rooms.get(room)?.doc.getText("content").toString() === "hi");
  });
});
