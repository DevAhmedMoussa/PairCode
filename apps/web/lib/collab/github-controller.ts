import type { WorkspaceController } from "./workspace-controller";

/** The GitHub panel's logic, without React (ADR 0009). Server rules live in lib/server/github. */

export type GithubStatus = {
  configured: boolean;
  account: { login: string } | null;
  repo: {
    owner: string;
    name: string;
    branch: string;
    url: string;
    syncedSha: string | null;
    syncedAt: string | null;
  } | null;
  canConnect: boolean;
  canSync: boolean;
};

export type RepoSummary = {
  owner: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  pushedAt: string | null;
};

export type GithubState = {
  status: GithubStatus | null;
  repos: RepoSummary[] | null;
  busy: null | "load" | "repos" | "connect" | "push" | "pull" | "disconnect";
  error: string | null;
  /** The last push or pull, for the panel ("Pushed 1a2b3c4 · 3 files"). */
  last: { text: string; url?: string } | null;
};

type PullReply =
  | { upToDate: true; sha: string }
  | {
      upToDate: false;
      sha: string;
      files: Array<{ path: string; text: string }>;
      deleted: string[];
      skippedCount: number;
    };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

const short = (sha: string) => sha.slice(0, 7);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export class GithubController {
  private state: GithubState = { status: null, repos: null, busy: null, error: null, last: null };
  private readonly subscribers = new Set<() => void>();

  constructor(
    readonly projectId: string,
    private readonly workspace: WorkspaceController,
  ) {}

  subscribe = (fn: () => void) => {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  };
  getState = () => this.state;

  private set(patch: Partial<GithubState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.subscribers) fn();
  }

  private get base() {
    return `/api/projects/${this.projectId}/github`;
  }

  /** Where "Connect GitHub" sends the browser (and back to this project afterwards). */
  connectUrl(): string {
    return `/api/github/connect?returnTo=${encodeURIComponent(`/p/${this.projectId}`)}`;
  }

  private async run(busy: GithubState["busy"], fn: () => Promise<void>): Promise<void> {
    if (this.state.busy) return;
    this.set({ busy, error: null });
    try {
      await fn();
    } catch (err) {
      this.set({ error: err instanceof Error ? err.message : "Something went wrong" });
    } finally {
      this.set({ busy: null });
    }
  }

  refresh(): Promise<void> {
    return this.run("load", async () => {
      this.set({ status: await call<GithubStatus>(this.base) });
    });
  }

  loadRepos(): Promise<void> {
    return this.run("repos", async () => {
      this.set({ repos: (await call<{ repos: RepoSummary[] }>("/api/github/repos")).repos });
    });
  }

  connect(owner: string, name: string, branch?: string): Promise<void> {
    return this.run("connect", async () => {
      await call(this.base, { method: "PUT", body: JSON.stringify({ owner, name, branch }) });
      this.set({ status: await call<GithubStatus>(this.base), last: null });
    });
  }

  create(name: string, isPrivate: boolean): Promise<void> {
    return this.run("connect", async () => {
      await call(this.base, {
        method: "PUT",
        body: JSON.stringify({ create: name, private: isPrivate }),
      });
      this.set({ status: await call<GithubStatus>(this.base), last: null });
    });
  }

  disconnectRepo(): Promise<void> {
    return this.run("disconnect", async () => {
      await call(this.base, { method: "DELETE" });
      this.set({ status: await call<GithubStatus>(this.base), last: null });
    });
  }

  disconnectAccount(): Promise<void> {
    return this.run("disconnect", async () => {
      await call("/api/github/account", { method: "DELETE" });
      this.set({ status: await call<GithubStatus>(this.base), repos: null });
    });
  }

  push(message: string): Promise<void> {
    return this.run("push", async () => {
      // Edits reach Postgres within ~500 ms (ADR 0003): let the last keystrokes land.
      await new Promise((r) => setTimeout(r, 700));
      const res = await call<{
        upToDate: boolean;
        sha: string;
        url: string;
        changed: number;
        deleted: number;
      }>(`${this.base}/push`, { method: "POST", body: JSON.stringify({ message }) });
      const what = res.upToDate
        ? "Nothing to push: GitHub already has these files"
        : `Pushed ${short(res.sha)} · ${plural(res.changed, "file")} changed${res.deleted ? `, ${res.deleted} deleted` : ""}`;
      this.set({ last: { text: what, url: res.upToDate ? undefined : res.url } });
      this.workspace.showToast(what);
      this.set({ status: await call<GithubStatus>(this.base) });
    });
  }

  pull(): Promise<void> {
    return this.run("pull", async () => {
      const res = await call<PullReply>(`${this.base}/pull`, { method: "POST" });
      if (res.upToDate) {
        this.set({ last: { text: "Already up to date" } });
        return;
      }
      const applied = await this.workspace.applyRemote(res.files, res.deleted);
      await call(`${this.base}/pull/confirm`, {
        method: "POST",
        body: JSON.stringify({ sha: res.sha }),
      });
      const parts = [
        applied.updated && `${applied.updated} updated`,
        applied.created && `${applied.created} new`,
        applied.removed && `${applied.removed} removed`,
        res.skippedCount && `${res.skippedCount} skipped (binary or too large)`,
      ].filter(Boolean);
      const what = `Pulled ${short(res.sha)}${parts.length ? ` · ${parts.join(", ")}` : ""}`;
      this.set({ last: { text: what } });
      this.workspace.showToast(what);
      this.set({ status: await call<GithubStatus>(this.base) });
    });
  }
}
