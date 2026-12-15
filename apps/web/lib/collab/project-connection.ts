import * as Y from "yjs";
import { restoreText } from "@paircode/editor";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { WebsocketProvider } from "y-websocket";
import { IndexeddbPersistence } from "y-indexeddb";
import {
  CLOSE_CODES,
  MessageType,
  TIMINGS,
  fileRoom,
  parseServerBroadcast,
  projectRoom,
  type AwarenessUser,
  type ClientBroadcast,
  type Role,
  type ServerBroadcast,
} from "@paircode/protocol";
import { syncUrl } from "@/lib/sync-url";

/** Tokens live 5 minutes; refresh a minute early so reconnects always carry a fresh one. */
const TOKEN_REFRESH_MS = (TIMINGS.wsJwtTtlSeconds - 60) * 1000;

type TokenResponse = {
  token: string;
  role: Role;
  user: AwarenessUser;
  /** The sync server's public URL, from the web server's runtime config (null: default). */
  syncUrl: string | null;
};

export type Status = "connecting" | "connected" | "disconnected";

export type DocConnection = {
  room: string;
  doc: Y.Doc;
  provider: WebsocketProvider;
  local: IndexeddbPersistence;
  /** True once the IndexedDB copy has been loaded (content can show before the network). */
  cached: Promise<void>;
};

export type ConnectionEvents = {
  status: (status: Status) => void;
  /** Access was refused (removed from the project, or role changed): stop and explain. */
  blocked: (reason: string) => void;
  broadcast: (message: ServerBroadcast) => void;
  /** A file room refused us (e.g. the file was deleted): its tab should close. */
  fileRefused: (fileId: string, reason: string) => void;
};

/**
 * Everything one browser tab needs to collaborate on a project:
 *   - one short-lived token (per project) shared by all its sockets, refreshed every 4 min;
 *   - the project room (file tree + presence for the whole project);
 *   - one room per *open* file, opened and closed with tabs (lazy loading, spec).
 * Each document is cached in IndexedDB, so content shows before the network answers and
 * edits made offline survive a reload.
 */
/** Close codes after which reconnecting is pointless, with what to tell the user. */
const REFUSALS: Partial<Record<number, { project: string; file: string }>> = {
  [CLOSE_CODES.forbidden]: {
    project: "Access to this project was refused (your role may have changed).",
    file: "That file can't be opened (it may have been deleted).",
  },
  [CLOSE_CODES.tooLarge]: {
    project: "This project's file tree reached the size limit.",
    file: "That file reached the 2 MB limit; further edits are refused.",
  },
  [CLOSE_CODES.roomFull]: {
    project: "This project already has the maximum number of editors connected.",
    file: "That file already has the maximum number of editors connected.",
  },
};

export class ProjectConnection {
  readonly project: DocConnection;
  private readonly files = new Map<string, { conn: DocConnection; refs: number }>();
  private readonly listeners: { [K in keyof ConnectionEvents]: Set<ConnectionEvents[K]> } = {
    status: new Set(),
    blocked: new Set(),
    broadcast: new Set(),
    fileRefused: new Set(),
  };
  private token = "";
  private serverUrl = syncUrl();
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;
  identity: TokenResponse | null = null;

  constructor(readonly projectId: string) {
    this.project = this.connect(projectRoom(projectId));
    // Our stateless "broadcast" message (not part of y-websocket): register its reader.
    this.project.provider.messageHandlers[MessageType.broadcast] = (_enc, decoder) => {
      const message = parseServerBroadcast(decoding.readVarString(decoder));
      if (message) this.emit("broadcast", message);
    };
    this.project.provider.on("status", ({ status }: { status: Status }) =>
      this.emit("status", status),
    );
  }

  get awareness() {
    return this.project.provider.awareness;
  }

  on<K extends keyof ConnectionEvents>(event: K, listener: ConnectionEvents[K]): () => void {
    this.listeners[event].add(listener);
    return () => this.listeners[event].delete(listener);
  }

  private emit<K extends keyof ConnectionEvents>(
    event: K,
    ...args: Parameters<ConnectionEvents[K]>
  ): void {
    for (const l of this.listeners[event]) (l as (...a: typeof args) => void)(...args);
  }

  /** Fetches the first token (and who we are), then connects. */
  async start(): Promise<TokenResponse | null> {
    const result = await this.refreshToken();
    if (!result || this.destroyed) return null;
    this.identity = result;
    this.refreshTimer = setInterval(() => void this.refreshToken(), TOKEN_REFRESH_MS);
    this.project.provider.connect();
    for (const { conn } of this.files.values()) conn.provider.connect();
    return result;
  }

  private async refreshToken(): Promise<TokenResponse | null> {
    const res = await fetch(`/api/projects/${this.projectId}/ws-token`, { cache: "no-store" });
    if (this.destroyed) return null;
    if (!res.ok) {
      this.block("You no longer have access to this project.");
      return null;
    }
    const result = (await res.json()) as TokenResponse;
    this.token = result.token;
    if (result.syncUrl && result.syncUrl !== this.serverUrl) {
      // Takes effect on the next (re)connect; connections only start after the first token.
      this.serverUrl = result.syncUrl.replace(/\/+$/, "");
      for (const conn of this.allConnections()) conn.provider.serverUrl = this.serverUrl;
    }
    // y-websocket reads `params` on every (re)connect.
    for (const conn of this.allConnections()) conn.provider.params = { token: this.token };
    return result;
  }

  private block(reason: string): void {
    for (const conn of this.allConnections()) {
      conn.provider.shouldConnect = false;
      conn.provider.disconnect();
    }
    this.emit("blocked", reason);
  }

  private allConnections(): DocConnection[] {
    return [this.project, ...[...this.files.values()].map((f) => f.conn)];
  }

  private connect(room: string): DocConnection {
    const doc = new Y.Doc();
    const local = new IndexeddbPersistence(`paircode:${room}`, doc);
    const provider = new WebsocketProvider(this.serverUrl, room, doc, {
      connect: false,
      maxBackoffTime: TIMINGS.reconnectMaxMs,
      params: { token: this.token },
    });
    provider.on("connection-close", (event: CloseEvent | null) => {
      if (!event || this.destroyed) return;
      const refusal = REFUSALS[event.code];
      if (event.code === CLOSE_CODES.unauthorized) {
        void this.refreshToken(); // expired while away: new token before the next retry
      } else if (refusal) {
        // Retrying wouldn't help: stop, and tell the user why.
        provider.shouldConnect = false;
        const reason = refusal;
        if (room === this.project.room) this.block(reason.project);
        else this.emit("fileRefused", room.slice("file:".length), reason.file);
      }
      // 4000 (instance shutting down) and 4008 (rate limited) just reconnect with backoff.
    });
    const cached = new Promise<void>((resolve) => local.once("synced", () => resolve()));
    return { room, doc, provider, local, cached };
  }

  /** Opens (or re-uses) a file's room. Every openFile needs a matching closeFile. */
  openFile(fileId: string): DocConnection {
    const existing = this.files.get(fileId);
    if (existing) {
      existing.refs += 1;
      return existing.conn;
    }
    const conn = this.connect(fileRoom(fileId));
    // Presence lives in the project room; file rooms carry text only.
    conn.provider.awareness.setLocalState(null);
    this.files.set(fileId, { conn, refs: 1 });
    if (this.token) conn.provider.connect();
    return conn;
  }

  closeFile(fileId: string): void {
    const entry = this.files.get(fileId);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    this.files.delete(fileId);
    this.dispose(entry.conn);
  }

  /**
   * Fills a newly registered (empty) file with `text` through its sync room, the same path
   * typing takes, and resolves once the socket has handed it to the network. Returns false
   * if the server didn't answer in time. The IndexedDB copy keeps the text either way, so
   * it is sent again the next time anyone in this browser opens the file.
   */
  async writeNewFile(fileId: string, text: string, timeoutMs = 20_000): Promise<boolean> {
    return this.writeFile(fileId, text, "new", timeoutMs);
  }

  /**
   * Like writeNewFile, for "new" (fill an empty file) or "replace" (make an existing file's
   * text equal `text` with a minimal diff, as a version restore does, so unchanged parts
   * keep their identity and anyone typing elsewhere in the file merges normally).
   */
  async writeFile(
    fileId: string,
    text: string,
    mode: "new" | "replace",
    timeoutMs = 20_000,
  ): Promise<boolean> {
    const conn = this.openFile(fileId);
    const { provider } = conn;
    try {
      const synced =
        provider.synced ||
        (await new Promise<boolean>((resolve) => {
          const done = (ok: boolean) => {
            clearTimeout(timer);
            provider.off("sync", onSync);
            resolve(ok);
          };
          const onSync = (isSynced: boolean) => isSynced && done(true);
          const timer = setTimeout(() => done(false), timeoutMs);
          provider.on("sync", onSync);
        }));
      if (!synced || this.destroyed) return false;
      const content = conn.doc.getText("content");
      if (mode === "replace") restoreText(content, text, null);
      else if (content.length === 0 && text) content.insert(0, text);
      const deadline = Date.now() + timeoutMs;
      while (provider.ws && provider.ws.bufferedAmount > 0) {
        if (Date.now() > deadline) return false;
        await new Promise((r) => setTimeout(r, 25));
      }
      return provider.wsconnected;
    } finally {
      this.closeFile(fileId);
    }
  }

  /** Sends a stateless message to everyone else in the project room. */
  broadcast(message: ClientBroadcast): void {
    const ws = this.project.provider.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.broadcast);
    encoding.writeVarString(encoder, JSON.stringify(message));
    ws.send(encoding.toUint8Array(encoder));
  }

  private dispose(conn: DocConnection): void {
    conn.provider.destroy();
    void conn.local.destroy();
    conn.doc.destroy();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    for (const { conn } of this.files.values()) this.dispose(conn);
    this.files.clear();
    this.dispose(this.project);
  }
}
