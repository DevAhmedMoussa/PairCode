import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { signSyncToken, type Role } from "@paircode/protocol";
import { MemoryAccessStore, createAuthorizer } from "../src/auth.js";
import { MemoryDocStore, type DocStore, type PersistenceOptions } from "../src/persistence.js";
import type { Bus, LockService } from "../src/bus.js";
import type { RoomLimits } from "../src/limits.js";
import { startSyncServer, type SyncServer } from "../src/server.js";

export const SECRET = "test-secret-".padEnd(40, "x");
export const PROJECT = "p1";

export type TestClient = {
  doc: Y.Doc;
  text: Y.Text;
  provider: WebsocketProvider;
  destroy: () => void;
};

export type TestEnv = {
  server: SyncServer;
  access: MemoryAccessStore;
  store: DocStore | null;
  /** Registers a fresh document in PROJECT and returns its room name. */
  room: (kind?: "file" | "project") => string;
  /** Makes `userId` a member of PROJECT with `role` and returns a valid token. */
  token: (userId: string, role?: Role, projectId?: string) => Promise<string>;
  client: (room: string, token: string, opts?: { connect?: boolean }) => TestClient;
  close: () => Promise<void>;
};

let roomCounter = 0;
/** A fresh, valid room name per test. */
export function uniqueRoom(kind: "file" | "project" = "file"): string {
  roomCounter += 1;
  return `${kind}:t${process.pid}_${roomCounter}`;
}

export async function startTestEnv(
  opts: {
    store?: DocStore | null;
    access?: MemoryAccessStore;
    persistence?: PersistenceOptions;
    heartbeatIntervalMs?: number;
    roomIdleMs?: number;
    port?: number;
    instanceId?: string;
    bus?: Bus | null;
    locks?: LockService | null;
    lockTtlMs?: number;
    roomLimits?: Partial<RoomLimits>;
    metricsPort?: number | null;
    allowedOrigins?: string[] | null;
  } = {},
): Promise<TestEnv> {
  const access = opts.access ?? new MemoryAccessStore();
  const store = opts.store === undefined ? new MemoryDocStore() : opts.store;
  const server = await startSyncServer({
    port: opts.port ?? 0,
    host: "127.0.0.1",
    instanceId: opts.instanceId ?? "test",
    authorize: createAuthorizer(SECRET, access),
    store,
    persistence: opts.persistence,
    heartbeatIntervalMs: opts.heartbeatIntervalMs,
    roomIdleMs: opts.roomIdleMs,
    bus: opts.bus,
    locks: opts.locks,
    lockTtlMs: opts.lockTtlMs,
    roomLimits: opts.roomLimits,
    allowedOrigins: opts.allowedOrigins,
    metricsPort: opts.metricsPort,
  });
  const clients: TestClient[] = [];
  return {
    server,
    access,
    store,
    room: (kind = "file") => {
      const name = uniqueRoom(kind);
      access.addDocument(name, PROJECT);
      return name;
    },
    token: async (userId, role = "EDITOR", projectId = PROJECT) => {
      access.setRole(projectId, userId, role);
      return signSyncToken(
        {
          sub: userId,
          pid: projectId,
          user: { id: userId, name: `User ${userId}`, avatarUrl: "", color: "#2563eb" },
        },
        SECRET,
      );
    },
    client: (room, token, { connect = true } = {}) => {
      const c = connectClient(server.port, room, token, connect);
      clients.push(c);
      return c;
    },
    close: async () => {
      for (const c of clients.splice(0)) c.destroy();
      await server.close();
    },
  };
}

/** A real y-websocket client (the same provider the browser uses) running in Node. */
export function connectClient(
  port: number,
  room: string,
  token: string,
  connect = true,
): TestClient {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://127.0.0.1:${port}`, room, doc, {
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    disableBc: true,
    connect,
    params: { token },
  });
  return {
    doc,
    text: doc.getText("content"),
    provider,
    destroy: () => {
      provider.destroy();
      doc.destroy();
    },
  };
}

export function waitForSynced(client: TestClient): Promise<void> {
  if (client.provider.synced) return Promise.resolve();
  return new Promise((resolve) => {
    const onSync = (synced: boolean) => {
      if (!synced) return;
      client.provider.off("sync", onSync);
      resolve();
    };
    client.provider.on("sync", onSync);
  });
}

export async function waitFor(
  check: () => boolean,
  { timeoutMs = 3000, intervalMs = 5 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Opens a raw socket (no Yjs client) to a room and resolves with its close code. */
export function rawSocket(port: number, path: string): { ws: WebSocket; closed: Promise<number> } {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/${path}`);
  const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
  return { ws, closed };
}

export { startSyncServer, type SyncServer };
