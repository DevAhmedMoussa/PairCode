import type { ServerBroadcast } from "@paircode/protocol";
import type { EditorSession } from "@paircode/editor";

/** Shapes returned by the Phase 5 routes (see lib/server/collab.ts). */
export type Author = { id: string; name: string; avatarUrl: string | null; color: string };
export type CommentView = {
  id: string;
  parentId: string | null;
  anchor: string;
  body: string;
  resolved: boolean;
  createdAt: string;
  editedAt: string | null;
  author: Author;
};
export type VersionSummary = {
  id: string;
  label: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
};
export type ChatView = { id: string; body: string; createdAt: string; author: Author };

export type Panel = "comments" | "history" | "chat";
export type Thread = { root: CommentView; replies: CommentView[]; line: number | null };

export type ReviewState = {
  panel: Panel | null;
  /** The file the comments and versions belong to. */
  fileId: string | null;
  comments: CommentView[];
  showResolved: boolean;
  /** A new thread being written, on this line. */
  draftLine: number | null;
  versions: VersionSummary[];
  /** The version open in the diff view, with its text. */
  diff: (VersionSummary & { text: string }) | null;
  chat: ChatView[];
  unreadChat: number;
  error: string | null;
  /** Bumped when the text changes, so line numbers in the panel re-render. */
  revision: number;
};

type Host = {
  projectId: string;
  readOnly: boolean;
  session: () => EditorSession | null;
  broadcast: (
    message:
      | { kind: "refresh"; topic: "comments"; fileId: string }
      | {
          kind: "refresh";
          topic: "chat";
        },
  ) => void;
  toast: (text: string) => void;
  selfUserId: () => string | null;
};

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

/**
 * Phase 5 side panels, without React: line comments, version history (diff and restore) and
 * chat. Comments, versions and chat live in Postgres behind REST routes; after a change the
 * client sends a `refresh` room broadcast so the others re-fetch (and everyone re-fetches on
 * reconnect, so a lost nudge only delays an update).
 */
export class ReviewController {
  private state: ReviewState = {
    panel: null,
    fileId: null,
    comments: [],
    showResolved: false,
    draftLine: null,
    versions: [],
    diff: null,
    chat: [],
    unreadChat: 0,
    error: null,
    revision: 0,
  };
  private readonly subscribers = new Set<() => void>();
  private chatLoaded = false;
  private destroyed = false;

  constructor(private readonly host: Host) {}

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  };

  getState = (): ReviewState => this.state;

  private set(patch: Partial<ReviewState>): void {
    if (this.destroyed) return;
    this.state = { ...this.state, ...patch };
    for (const s of this.subscribers) s();
  }

  private get base(): string {
    return `/api/projects/${this.host.projectId}`;
  }

  private fail(err: unknown): void {
    this.set({ error: err instanceof Error ? err.message : "Something went wrong" });
  }

  // ---------- lifecycle hooks called by the workspace ----------

  /** The active file changed (or was closed). */
  onActiveFile(fileId: string | null): void {
    if (fileId === this.state.fileId) return;
    this.set({ fileId, comments: [], versions: [], diff: null, draftLine: null, error: null });
    void this.loadComments();
    if (this.state.panel === "history") void this.loadVersions();
  }

  /** Text of the active file changed: anchors may have moved to other lines. */
  onTextChange(): void {
    if (this.state.panel === "comments") this.set({ revision: this.state.revision + 1 });
  }

  /** Reconnected: anything may have changed while we were away. */
  onReconnect(): void {
    void this.loadComments();
    // The first load also sets the starting point for the unread badge.
    void this.loadChat(this.chatLoaded);
  }

  onBroadcast(message: ServerBroadcast): void {
    if (message.kind !== "refresh" || message.from.id === this.host.selfUserId()) return;
    if (message.topic === "comments" && message.fileId === this.state.fileId) {
      void this.loadComments();
    } else if (message.topic === "chat") {
      void this.loadChat(true);
    }
  }

  open(panel: Panel | null): void {
    this.set({ panel: this.state.panel === panel ? null : panel, error: null });
    if (this.state.panel === "history") void this.loadVersions();
    if (this.state.panel === "chat") {
      this.set({ unreadChat: 0 });
      void this.loadChat(this.chatLoaded);
    }
  }

  dismissError(): void {
    this.set({ error: null });
  }

  // ---------- comments ----------

  async loadComments(): Promise<void> {
    const fileId = this.state.fileId;
    if (!fileId) {
      this.host.session()?.setCommentMarkers([]);
      return;
    }
    try {
      const { comments } = await api<{ comments: CommentView[] }>(
        `${this.base}/files/${fileId}/comments`,
      );
      if (this.state.fileId !== fileId) return; // switched files meanwhile
      this.set({ comments });
      this.renderMarkers();
    } catch (err) {
      this.fail(err);
    }
  }

  private renderMarkers(): void {
    const session = this.host.session();
    if (!session || session.activeFileId !== this.state.fileId) return;
    session.setCommentMarkers(
      this.state.comments
        .filter((c) => !c.parentId && (this.state.showResolved || !c.resolved))
        .map((c) => ({ id: c.id, anchor: fromBase64(c.anchor), resolved: c.resolved })),
    );
  }

  /** Threads of the active file, in line order (unresolvable anchors last). */
  threads(): Thread[] {
    const session = this.host.session();
    const roots = this.state.comments.filter((c) => !c.parentId);
    const threads = roots
      .filter((c) => this.state.showResolved || !c.resolved)
      .map((root) => ({
        root,
        replies: this.state.comments.filter((c) => c.parentId === root.id),
        line: session?.lineOfAnchor(fromBase64(root.anchor)) ?? null,
      }));
    return threads.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
  }

  resolvedCount(): number {
    return this.state.comments.filter((c) => !c.parentId && c.resolved).length;
  }

  setShowResolved(showResolved: boolean): void {
    this.set({ showResolved });
    this.renderMarkers();
  }

  /** Starts a new thread on the caret's line (button and Ctrl+Alt+M). */
  startComment(line?: number): void {
    const at = line ?? this.host.session()?.caretLine() ?? null;
    if (at === null) {
      this.host.toast("Open a file and put the cursor on a line first");
      return;
    }
    this.set({ panel: "comments", draftLine: at });
  }

  cancelDraft(): void {
    this.set({ draftLine: null });
  }

  /** Opens the comments panel at the thread on `line` (glyph margin click). */
  focusLine(line: number): void {
    this.set({ panel: "comments" });
    this.host.session()?.revealLine(line);
  }

  async addComment(body: string): Promise<boolean> {
    const { fileId, draftLine } = this.state;
    const anchor = draftLine === null ? null : this.host.session()?.anchorForLine(draftLine);
    if (!fileId || !anchor) return false;
    try {
      await api(`${this.base}/files/${fileId}/comments`, {
        method: "POST",
        body: JSON.stringify({ body, anchor: toBase64(anchor) }),
      });
      this.set({ draftLine: null });
      await this.commentsChanged(fileId);
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  async reply(parentId: string, body: string): Promise<boolean> {
    const fileId = this.state.fileId;
    if (!fileId) return false;
    try {
      await api(`${this.base}/files/${fileId}/comments`, {
        method: "POST",
        body: JSON.stringify({ body, parentId }),
      });
      await this.commentsChanged(fileId);
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  async updateComment(id: string, patch: { body?: string; resolved?: boolean }): Promise<void> {
    const fileId = this.state.fileId;
    if (!fileId) return;
    try {
      await api(`${this.base}/comments/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
      await this.commentsChanged(fileId);
    } catch (err) {
      this.fail(err);
    }
  }

  async deleteComment(id: string): Promise<void> {
    const fileId = this.state.fileId;
    if (!fileId) return;
    try {
      await api(`${this.base}/comments/${id}`, { method: "DELETE" });
      await this.commentsChanged(fileId);
    } catch (err) {
      this.fail(err);
    }
  }

  private async commentsChanged(fileId: string): Promise<void> {
    this.host.broadcast({ kind: "refresh", topic: "comments", fileId });
    await this.loadComments();
  }

  // ---------- version history ----------

  async loadVersions(): Promise<void> {
    const fileId = this.state.fileId;
    if (!fileId) return;
    try {
      const { versions } = await api<{ versions: VersionSummary[] }>(
        `${this.base}/files/${fileId}/versions`,
      );
      if (this.state.fileId === fileId) this.set({ versions });
    } catch (err) {
      this.fail(err);
    }
  }

  async nameVersion(label: string): Promise<boolean> {
    const fileId = this.state.fileId;
    if (!fileId) return false;
    try {
      await api(`${this.base}/files/${fileId}/versions`, {
        method: "POST",
        body: JSON.stringify({ label }),
      });
      await this.loadVersions();
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  async openDiff(versionId: string): Promise<void> {
    const fileId = this.state.fileId;
    if (!fileId) return;
    try {
      const { version } = await api<{ version: VersionSummary & { text: string } }>(
        `${this.base}/files/${fileId}/versions/${versionId}`,
      );
      if (this.state.fileId === fileId) this.set({ diff: version });
    } catch (err) {
      this.fail(err);
    }
  }

  closeDiff(): void {
    this.set({ diff: null });
  }

  /**
   * Restores the open version: the difference is applied as our own edit, so everyone sees
   * it and Ctrl+Z undoes it.
   */
  restore(): void {
    const { diff } = this.state;
    const session = this.host.session();
    if (!diff || !session || this.host.readOnly) return;
    const result = session.restoreActive(diff.text);
    this.set({ diff: null });
    if (!result) return;
    const name = diff.label ? `"${diff.label}"` : "the version";
    this.host.toast(
      result.deleted + result.inserted === 0
        ? "Already identical to this version"
        : `Restored ${name}. Ctrl+Z undoes it.`,
    );
    session.focus();
  }

  // ---------- chat ----------

  /**
   * Loads the chat. `onlyNew` (after the first load): fetch what came after the last
   * message we have, append it, and count other people's messages as unread while the
   * chat panel is closed.
   */
  async loadChat(onlyNew: boolean): Promise<void> {
    const incremental = onlyNew && this.chatLoaded;
    const last = this.state.chat.at(-1)?.id;
    const query = incremental && last ? `?after=${last}` : "";
    try {
      const { messages } = await api<{ messages: ChatView[] }>(`${this.base}/chat${query}`);
      const known = new Set(this.state.chat.map((m) => m.id));
      const fresh = messages.filter((m) => !known.has(m.id));
      const chat = incremental ? [...this.state.chat, ...fresh].slice(-500) : messages;
      const self = this.host.selfUserId();
      const unread =
        this.state.panel === "chat" || !incremental
          ? this.state.unreadChat
          : this.state.unreadChat + fresh.filter((m) => m.author.id !== self).length;
      this.chatLoaded = true;
      this.set({ chat, unreadChat: unread });
    } catch (err) {
      this.fail(err);
    }
  }

  async sendChat(body: string): Promise<boolean> {
    try {
      await api(`${this.base}/chat`, { method: "POST", body: JSON.stringify({ body }) });
      this.host.broadcast({ kind: "refresh", topic: "chat" });
      await this.loadChat(true);
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.subscribers.clear();
  }
}
