import type * as Y from "yjs";
import type { editor as MonacoEditor } from "monaco-editor";
import { FILES_MAP, type FileEntry, type ServerBroadcast } from "@paircode/protocol";
import {
  EditorSession,
  freePath,
  isTyping,
  newPathError,
  peopleInRoom,
  pickFollowee,
  planDelete,
  planMove,
  readAllPresence,
  readEntries,
  type MonacoApi,
  type Presence,
} from "@paircode/editor";
import { describeUpload, planUpload, type UploadSkip, type UploadSource } from "../upload-plan";
import { currentTheme } from "@/lib/theme";
import { ProjectConnection, type Status } from "./project-connection";
import { ReviewController } from "./review-controller";

export type Toast = { id: number; text: string; action?: { label: string; run: () => void } };

export type WorkspaceState = {
  ready: boolean;
  status: Status;
  /** Content is showing from IndexedDB while the server is unreachable. */
  offlineCopy: boolean;
  entries: Array<[string, FileEntry]>;
  tabs: string[];
  activeId: string | null;
  people: Presence[];
  selfUserId: string | null;
  following: string | null;
  toast: Toast | null;
  summon: ServerBroadcast | null;
  blocked: string | null;
  /** Files from the user's computer being added (progress for the file tree). */
  uploading: { done: number; total: number; label: string } | null;
  now: number;
};

const SUMMON_TIMEOUT_MS = 20_000;
/** File ids registered per request, and file rooms written to at the same time. */
const UPLOAD_BATCH = 200;
const UPLOAD_PARALLEL = 4;

/** "a/b/c.ts" → ["a", "a/b"]. */
function parentsOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}
const TOAST_MS = 6_000;

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * The project page's logic, without React: tabs, file tree operations, presence, follow
 * mode and "bring everyone here". The React component renders `state` and calls methods.
 */
export class WorkspaceController {
  readonly conn: ProjectConnection;
  readonly editor: MonacoEditor.IStandaloneCodeEditor;
  /** Comments, version history and chat (Phase 5). */
  readonly review: ReviewController;
  session: EditorSession | null = null;
  private state: WorkspaceState;
  private readonly subscribers = new Set<() => void>();
  private readonly files: Y.Map<unknown>;
  private readonly cleanups: Array<() => void> = [];
  private lastViewport = "";
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private summonTimer: ReturnType<typeof setTimeout> | null = null;
  private tabsRestored = false;
  private readonly tabsKey: string;

  constructor(
    readonly projectId: string,
    private readonly readOnly: boolean,
    readonly monaco: MonacoApi,
    container: HTMLElement,
  ) {
    this.tabsKey = `paircode:tabs:${projectId}`;
    this.state = {
      ready: false,
      status: "connecting",
      offlineCopy: false,
      entries: [],
      tabs: [],
      activeId: null,
      people: [],
      selfUserId: null,
      following: null,
      toast: null,
      summon: null,
      blocked: null,
      uploading: null,
      now: Date.now(),
    };
    this.conn = new ProjectConnection(projectId);
    this.files = this.conn.project.doc.getMap(FILES_MAP);
    this.editor = monaco.editor.create(container, {
      model: null,
      theme: `paircode-${currentTheme()}`, // defined in lib/monaco/setup.ts
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 14,
      fontFamily: "var(--font-jetbrains), ui-monospace, Menlo, Consolas, monospace",
      fontLigatures: true,
      lineHeight: 22,
      cursorBlinking: "smooth",
      renderLineHighlight: "all",
      padding: { top: 16 },
      // Comment markers live in the glyph margin.
      glyphMargin: true,
      // Comfort only: the sync server is what actually refuses a viewer's edits.
      readOnly: true,
    });

    this.review = new ReviewController({
      projectId,
      readOnly,
      session: () => this.session,
      broadcast: (message) => this.conn.broadcast(message),
      toast: (text) => this.showToast(text),
      selfUserId: () => this.state.selfUserId,
    });
    // Ctrl/Cmd+Alt+M: comment on the current line (viewers may comment too).
    this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM, () =>
      this.review.startComment(),
    );

    const onTree = () => this.syncTree();
    this.files.observe(onTree);
    this.cleanups.push(() => this.files.unobserve(onTree));
    void this.conn.project.cached.then(() => {
      if (this.state.status !== "connected") this.set({ offlineCopy: true });
      this.syncTree();
    });

    this.cleanups.push(
      this.conn.on("status", (status) => {
        this.set({ status, offlineCopy: status !== "connected" && this.state.offlineCopy });
        if (status === "connected" && this.session) this.review.onReconnect();
      }),
      this.conn.on("blocked", (blocked) => this.set({ blocked })),
      this.conn.on("broadcast", (message) => this.onBroadcast(message)),
      this.conn.on("fileRefused", (fileId, reason) => {
        this.closeTab(fileId);
        this.showToast(reason);
      }),
    );
    this.conn.project.provider.on("sync", (synced: boolean) => {
      if (synced) this.set({ offlineCopy: false });
    });

    // Re-render once a second while anyone is "typing", so the indicator expires.
    const tick = setInterval(() => {
      const now = Date.now();
      if (this.state.people.some((p) => p.typingUntil && p.typingUntil > now - 1000)) {
        this.set({ now });
      }
    }, 1000);
    this.cleanups.push(() => clearInterval(tick));
  }

  async start(): Promise<void> {
    const identity = await this.conn.start();
    if (!identity) return;
    const session = new EditorSession({
      monaco: this.monaco,
      editor: this.editor,
      awareness: this.conn.awareness,
      user: identity.user,
      readOnly: this.readOnly,
      onActiveTextChange: () => this.review.onTextChange(),
      onCommentMarkerClick: (line) => this.review.focusLine(line),
    });
    this.session = session;
    this.cleanups.push(
      session.onUserInteraction(() => {
        if (this.state.following) this.stopFollowing("Stopped following");
      }),
    );
    const onAwareness = () => this.syncPresence();
    this.conn.awareness.on("change", onAwareness);
    this.cleanups.push(() => this.conn.awareness.off("change", onAwareness));
    // Re-attach tabs opened before the session existed (restored from IndexedDB quickly).
    for (const id of this.state.tabs) this.attach(id);
    session.show(this.state.activeId);
    this.set({ ready: true, selfUserId: identity.user.id });
    this.syncPresence();
    this.review.onActiveFile(this.state.activeId);
    this.review.onReconnect();
  }

  // ---------- store plumbing (for useSyncExternalStore) ----------

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  };

  getState = (): WorkspaceState => this.state;

  private set(patch: Partial<WorkspaceState>): void {
    this.state = { ...this.state, ...patch };
    for (const s of this.subscribers) s();
  }

  // ---------- file tree ----------

  private entry(id: string): FileEntry | undefined {
    return this.state.entries.find(([eid]) => eid === id)?.[1];
  }

  private syncTree(): void {
    const entries = readEntries(this.files.entries());
    this.set({ entries });
    // Close tabs whose file disappeared; keep models' languages in step with renames.
    for (const id of this.state.tabs) {
      const e = entries.find(([eid]) => eid === id)?.[1];
      if (!e || e.isDir) this.closeTab(id);
      else this.session?.rename(id, e.path);
    }
    if (!this.tabsRestored && entries.length > 0) {
      this.tabsRestored = true;
      this.restoreTabs();
    }
  }

  private restoreTabs(): void {
    const files = this.state.entries.filter(([, e]) => !e.isDir);
    let saved: { tabs: string[]; active: string | null } = { tabs: [], active: null };
    try {
      saved = JSON.parse(localStorage.getItem(this.tabsKey) ?? "") as typeof saved;
    } catch {
      // nothing saved
    }
    const exists = (id: string) => files.some(([fid]) => fid === id);
    const tabs = (saved.tabs ?? []).filter(exists);
    if (tabs.length === 0) {
      const first =
        files.find(([, e]) => e.path === "main.ts") ??
        [...files].sort((a, b) => a[1].path.localeCompare(b[1].path))[0];
      if (first) tabs.push(first[0]);
    }
    for (const id of tabs) this.openTab(id, { activate: false });
    const active = saved.active && tabs.includes(saved.active) ? saved.active : (tabs[0] ?? null);
    if (active) this.activate(active, { byUser: false });
  }

  private saveTabs(): void {
    localStorage.setItem(
      this.tabsKey,
      JSON.stringify({ tabs: this.state.tabs, active: this.state.activeId }),
    );
  }

  /** Creates a file or folder named `name` inside `dir`. Returns an error message or null. */
  async create(dir: string, name: string, isDir: boolean): Promise<string | null> {
    if (this.readOnly) return "Viewers can't change files";
    const path = dir ? `${dir}/${name}` : name;
    const error = newPathError(this.state.entries, path);
    if (error) return error;
    let id: string;
    if (isDir) {
      id = randomId(); // folders have no content document
    } else {
      const res = await fetch(`/api/projects/${this.projectId}/files`, { method: "POST" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return body.error ?? "Could not create the file";
      }
      id = ((await res.json()) as { fileId: string }).fileId;
    }
    const entry: FileEntry = {
      path,
      isDir,
      createdBy: this.state.selfUserId ?? "",
      createdAt: Date.now(),
    };
    this.files.set(id, entry);
    if (!isDir) this.activate(id);
    return null;
  }

  /**
   * Adds files from the user's computer inside `dir`, keeping their folders. Each file is
   * registered over REST, filled through its own sync room, and only then do all of them
   * enter the tree in one transaction, so nobody opens a half-written file and everyone
   * sees the upload appear at once. Returns a one-line summary (also shown as a toast).
   */
  async upload(
    dir: string,
    sources: UploadSource[],
    alreadySkipped: UploadSkip[] = [],
  ): Promise<string> {
    if (this.readOnly) return "Viewers can't change files";
    if (this.state.uploading) return "Another transfer is already running";
    const plan = planUpload(this.state.entries, dir, sources);
    const skipped = [...alreadySkipped, ...plan.skipped];
    if (plan.files.length === 0) {
      const text = skipped.length ? describeUpload(0, skipped) : "Nothing to upload";
      this.showToast(text);
      return text;
    }
    this.set({ uploading: { done: 0, total: plan.files.length, label: "Uploading" } });
    let written: Array<{ id: string; path: string }>;
    try {
      const ids = await this.registerFiles(plan.files.length);
      const result = await this.runWrites(
        plan.files.map((f, i) => ({ id: ids[i] ?? "", path: f.path, text: f.text, mode: "new" })),
      );
      written = result.written;
      skipped.push(...result.failed.map((path) => ({ path, reason: "the server didn't answer" })));
    } catch (error) {
      this.set({ uploading: null });
      const text = error instanceof Error ? error.message : "Could not add the files";
      this.showToast(text);
      return text;
    }
    this.addToTree(written, plan.folders);
    this.set({ uploading: null });
    const first = [...written].sort((a, b) => a.path.localeCompare(b.path))[0];
    if (first && written.length === 1) this.activate(first.id);
    const text = describeUpload(written.length, skipped);
    this.showToast(text);
    return text;
  }

  /**
   * Applies files pulled from GitHub to the live project: existing files get a minimal
   * diff (open tabs update in place for everyone), new files are created as an upload is,
   * and files deleted on GitHub are removed. Throws if anything couldn't be written, so
   * the pull isn't confirmed and the next pull tries again.
   */
  async applyRemote(
    files: Array<{ path: string; text: string }>,
    deleted: string[],
  ): Promise<{ updated: number; created: number; removed: number }> {
    if (this.readOnly) throw new Error("Viewers can't change files");
    if (this.state.uploading) throw new Error("Another transfer is already running");
    const byPath = new Map<string, string>();
    const dirs = new Set<string>();
    for (const [id, e] of this.state.entries) {
      if (e.isDir) dirs.add(e.path);
      else byPath.set(e.path, id);
    }
    // Every pulled file is written; for an unchanged one the diff is a no-op.
    const changes = files;
    const toCreate = changes.filter((f) => !byPath.has(f.path));
    const toUpdate = changes.filter((f) => byPath.has(f.path));
    for (const f of toCreate) {
      // A remote file can't land where the project has a folder (or under a file).
      if (dirs.has(f.path) || parentsOf(f.path).some((p) => byPath.has(p))) {
        throw new Error(`"${f.path}" clashes with a folder or file in the project`);
      }
    }
    this.set({ uploading: { done: 0, total: changes.length, label: "Pulling" } });
    try {
      const ids = toCreate.length ? await this.registerFiles(toCreate.length) : [];
      const jobs = [
        ...toUpdate.map((f) => ({
          id: byPath.get(f.path) ?? "",
          path: f.path,
          text: f.text,
          mode: "replace" as const,
        })),
        ...toCreate.map((f, i) => ({
          id: ids[i] ?? "",
          path: f.path,
          text: f.text,
          mode: "new" as const,
        })),
      ];
      const { written, failed } = await this.runWrites(jobs);
      if (failed.length) throw new Error(`Couldn't write ${failed.length} file(s); pull again`);
      const createdIds = new Set(ids);
      const folders = [...new Set(toCreate.flatMap((f) => parentsOf(f.path)))]
        .filter((d) => !dirs.has(d))
        .sort();
      this.addToTree(
        written.filter((w) => createdIds.has(w.id)),
        folders,
      );
      const removeIds = deleted.map((p) => byPath.get(p)).filter((id): id is string => !!id);
      if (removeIds.length) {
        this.conn.project.doc.transact(() => {
          for (const id of removeIds) this.files.delete(id);
        });
      }
      return { updated: toUpdate.length, created: toCreate.length, removed: removeIds.length };
    } finally {
      this.set({ uploading: null });
    }
  }

  /** Registers `count` new file documents (in batches) and returns their ids. */
  private async registerFiles(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i += UPLOAD_BATCH) {
      const n = Math.min(UPLOAD_BATCH, count - i);
      const res = await fetch(`/api/projects/${this.projectId}/files`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ count: n }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Could not add the files");
      }
      ids.push(...((await res.json()) as { fileIds: string[] }).fileIds);
    }
    return ids;
  }

  /** Writes file texts through their sync rooms, a few at a time, counting progress. */
  private async runWrites(
    jobs: Array<{ id: string; path: string; text: string; mode: "new" | "replace" }>,
  ): Promise<{ written: Array<{ id: string; path: string }>; failed: string[] }> {
    const written: Array<{ id: string; path: string }> = [];
    const failed: string[] = [];
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        if (!job?.id) continue;
        if (await this.conn.writeFile(job.id, job.text, job.mode)) written.push(job);
        else failed.push(job.path);
        const progress = this.state.uploading;
        if (progress) this.set({ uploading: { ...progress, done: progress.done + 1 } });
      }
    };
    await Promise.all(Array.from({ length: UPLOAD_PARALLEL }, worker));
    return { written, failed };
  }

  /** Adds new files (and the folders they need) to the tree in one transaction. */
  private addToTree(written: Array<{ id: string; path: string }>, folders: string[]): void {
    if (written.length === 0) return;
    const by = this.state.selfUserId ?? "";
    const now = Date.now();
    this.conn.project.doc.transact(() => {
      for (const folder of folders) {
        if (!written.some((w) => w.path.startsWith(`${folder}/`))) continue;
        this.files.set(randomId(), { path: folder, isDir: true, createdBy: by, createdAt: now });
      }
      for (const w of written) {
        this.files.set(w.id, { path: w.path, isDir: false, createdBy: by, createdAt: now });
      }
    });
  }

  suggestName(dir: string, isDir: boolean): string {
    const path = freePath(this.state.entries, dir, isDir ? "folder" : "untitled.ts");
    return path.slice(dir ? dir.length + 1 : 0);
  }

  /** Renames or moves an entry (folders take their contents). Returns an error or null. */
  move(id: string, newPath: string): string | null {
    if (this.readOnly) return "Viewers can't change files";
    const plan = planMove(this.state.entries, id, newPath);
    if ("error" in plan) return plan.error;
    this.conn.project.doc.transact(() => {
      for (const [eid, e] of plan) this.files.set(eid, e);
    });
    return null;
  }

  remove(id: string): void {
    if (this.readOnly) return;
    const ids = planDelete(this.state.entries, id);
    this.conn.project.doc.transact(() => {
      for (const eid of ids) this.files.delete(eid);
    });
  }

  // ---------- tabs ----------

  private attach(fileId: string): void {
    const e = this.entry(fileId);
    if (!this.session || !e || this.session.isOpen(fileId)) return;
    const conn = this.conn.openFile(fileId);
    this.session.attach({ fileId, path: e.path, doc: conn.doc, text: conn.doc.getText("content") });
    // When following, the leader's viewport may point past what has loaded so far.
    conn.provider.once("sync", () => this.applyFollow(true));
    void conn.cached.then(() => this.applyFollow(true));
  }

  openTab(fileId: string, { activate = true } = {}): void {
    const e = this.entry(fileId);
    if (!e || e.isDir) return;
    if (!this.state.tabs.includes(fileId)) {
      this.set({ tabs: [...this.state.tabs, fileId] });
      this.attach(fileId);
    }
    if (activate) this.activate(fileId);
    this.saveTabs();
  }

  /** Shows a file. `byUser` clicks stop follow mode (spec: local navigation stops it). */
  activate(fileId: string, { byUser = true } = {}): void {
    if (byUser && this.state.following) this.stopFollowing("Stopped following");
    if (!this.state.tabs.includes(fileId)) {
      this.openTab(fileId, { activate: false });
      if (!this.state.tabs.includes(fileId)) return;
    }
    this.set({ activeId: fileId });
    this.session?.show(fileId);
    if (this.session) this.review.onActiveFile(fileId);
    this.saveTabs();
  }

  closeTab(fileId: string): void {
    const index = this.state.tabs.indexOf(fileId);
    if (index === -1) return;
    const tabs = this.state.tabs.filter((t) => t !== fileId);
    let activeId = this.state.activeId;
    if (activeId === fileId) activeId = tabs[index] ?? tabs[index - 1] ?? null;
    this.set({ tabs, activeId });
    this.session?.detach(fileId);
    if (this.session && this.session.activeFileId !== activeId) this.session.show(activeId);
    if (this.session) this.review.onActiveFile(activeId);
    this.conn.closeFile(fileId);
    this.saveTabs();
  }

  // ---------- presence & follow mode ----------

  private presences(): Presence[] {
    const aw = this.conn.awareness;
    return readAllPresence(aw.getStates() as Map<number, unknown>, aw.meta);
  }

  private syncPresence(): void {
    const self = this.state.selfUserId;
    this.set({ people: self ? peopleInRoom(this.presences(), self) : [], now: Date.now() });
    this.applyFollow(false);
  }

  /** Follow mode, steps 2-3 of the spec: open their file, match their viewport. */
  private applyFollow(force: boolean): void {
    const following = this.state.following;
    if (!following || !this.session) return;
    const target = pickFollowee(this.presences(), following);
    if (!target) {
      const name = this.state.people.find((p) => p.user.id === following)?.user.name;
      this.stopFollowing(name ? `${name} left` : "They left", false);
      return;
    }
    this.session.setFollowedClient(target.clientId);
    if (target.activeFileId && target.activeFileId !== this.state.activeId) {
      const e = this.entry(target.activeFileId);
      if (e && !e.isDir) {
        this.activate(target.activeFileId, { byUser: false });
        force = true;
      }
    }
    const viewport = JSON.stringify(target.viewport);
    if (target.viewport && target.activeFileId === this.state.activeId) {
      if (force || viewport !== this.lastViewport) this.session.revealViewport(target.viewport);
    }
    this.lastViewport = viewport;
  }

  follow(userId: string | null): void {
    if (userId === this.state.selfUserId) userId = null;
    this.set({ following: userId });
    this.conn.awareness.setLocalStateField("following", userId);
    this.lastViewport = "";
    if (!userId) this.session?.setFollowedClient(null);
    this.applyFollow(true);
  }

  private stopFollowing(prefix: string, offerResume = true): void {
    const userId = this.state.following;
    if (!userId) return;
    const name = this.state.people.find((p) => p.user.id === userId)?.user.name ?? "them";
    this.follow(null);
    this.showToast(
      prefix.endsWith("left") ? prefix : `${prefix} ${name}`,
      offerResume ? { label: "Resume", run: () => this.follow(userId) } : undefined,
    );
  }

  /** "Bring everyone here": a stateless message; each client asks its user. */
  summonEveryone(): void {
    this.conn.broadcast({ kind: "summon" });
    this.showToast("Asked everyone to follow you");
  }

  private onBroadcast(message: ServerBroadcast): void {
    if (message.kind === "refresh") {
      this.review.onBroadcast(message);
      return;
    }
    if (message.from.id === this.state.selfUserId) return;
    if (this.summonTimer) clearTimeout(this.summonTimer);
    this.set({ summon: message });
    this.summonTimer = setTimeout(() => this.set({ summon: null }), SUMMON_TIMEOUT_MS);
  }

  answerSummon(accept: boolean): void {
    const summon = this.state.summon;
    this.set({ summon: null });
    if (accept && summon) this.follow(summon.from.id);
  }

  isTyping(p: Presence): boolean {
    return isTyping(p, this.state.now);
  }

  pathOf(fileId: string | null): string | null {
    return fileId ? (this.entry(fileId)?.path ?? null) : null;
  }

  // ---------- toasts ----------

  showToast(text: string, action?: Toast["action"]): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.set({ toast: { id: Date.now(), text, action } });
    this.toastTimer = setTimeout(() => this.set({ toast: null }), TOAST_MS);
  }

  dismissToast(): void {
    this.set({ toast: null });
  }

  destroy(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    if (this.summonTimer) clearTimeout(this.summonTimer);
    this.cleanups.forEach((c) => c());
    this.review.destroy();
    this.session?.destroy();
    this.editor.dispose();
    this.conn.destroy();
    this.subscribers.clear();
  }
}
