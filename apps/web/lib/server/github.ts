import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { unzipSync } from "fflate";
import type { PrismaClient } from "@paircode/db";
import { canEdit } from "@paircode/protocol";
import { HttpError, forbidden, requireMember } from "./projects";
import { open, seal } from "./secret-box";
import {
  IMPORT_LIMITS,
  readLimited,
  readProjectFiles,
  selectFiles,
  type Skipped,
} from "./transfer";

/**
 * GitHub repositories for projects (ADR 0009).
 *
 *   - "Connect GitHub" is a separate OAuth grant with the `repo` scope; sign-in stays
 *     read-only. The token is sealed (secret-box) and only ever used server-side.
 *   - A project links to one repository + branch (owner decides). Editors push and pull
 *     with their *own* token, so GitHub's permissions apply to each person.
 *   - Push writes the project's saved files as one commit through the Git Data API. It
 *     sends only changed files and deletes only paths the project shared with the repo at
 *     the last sync, so files the project never held (images, build output) are kept.
 *   - Push is refused while GitHub has commits the project hasn't pulled: nothing on
 *     GitHub is ever overwritten silently.
 *   - Pull returns changed files to the client, which applies them to the live documents
 *     (a server can't safely write into a document a sync server holds; ADR 0006), then
 *     confirms, and only then does the project count as synced.
 */

export type GithubDeps = { fetch?: typeof fetch; apiUrl?: string; oauthUrl?: string };

const TOKEN_PURPOSE = "github-token";
const NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^(?!\/|.*\/\/|.*\.\.|.*\/$|.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
/** GitHub's compare API lists at most 300 files; past that we treat everything as changed. */
const COMPARE_MAX_FILES = 300;

const apiBase = (d: GithubDeps) =>
  (d.apiUrl ?? process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "");
const oauthBase = (d: GithubDeps) =>
  (d.oauthUrl ?? process.env.GITHUB_OAUTH_URL ?? "https://github.com").replace(/\/+$/, "");

export function oauthApp(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.AUTH_GITHUB_ID ?? "";
  const clientSecret = process.env.AUTH_GITHUB_SECRET ?? "";
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

// ---------- a minimal REST client ----------

class GithubAuthError extends Error {}

type Reply<T> = { status: number; data: T };

class GithubClient {
  constructor(
    private readonly token: string,
    private readonly deps: GithubDeps,
  ) {}

  async request<T>(method: string, path: string, body?: unknown): Promise<Reply<T>> {
    let res: Response;
    try {
      res = await (this.deps.fetch ?? fetch)(`${apiBase(this.deps)}${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${this.token}`,
          "x-github-api-version": "2022-11-28",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new HttpError(502, "GitHub didn't answer in time");
    }
    if (res.status === 401) throw new GithubAuthError();
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.status >= 500) throw new HttpError(502, `GitHub answered ${res.status}`);
    return { status: res.status, data: data as T };
  }

  /** Raw bytes (zip archives), following GitHub's redirect to its download host. */
  async download(path: string, max: number): Promise<Uint8Array> {
    let res: Response;
    try {
      res = await (this.deps.fetch ?? fetch)(`${apiBase(this.deps)}${path}`, {
        headers: { authorization: `Bearer ${this.token}`, "x-github-api-version": "2022-11-28" },
        redirect: "follow",
        signal: AbortSignal.timeout(IMPORT_LIMITS.timeoutMs * 2),
      });
    } catch {
      throw new HttpError(502, "GitHub didn't answer in time");
    }
    if (res.status === 401) throw new GithubAuthError();
    if (!res.ok) throw new HttpError(502, `GitHub answered ${res.status}`);
    return readLimited(res, max, "The repository is larger than 30 MB");
  }
}

function message(data: unknown): string {
  const m = (data as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m : "";
}

/** Runs `fn` with the user's GitHub client; a revoked token forgets the connection. */
async function withClient<T>(
  db: PrismaClient,
  userId: string,
  deps: GithubDeps,
  fn: (gh: GithubClient) => Promise<T>,
): Promise<T> {
  const access = await db.githubAccess.findUnique({ where: { userId } });
  const token = access ? open(access.sealedToken, TOKEN_PURPOSE) : null;
  if (!token) throw new HttpError(412, "Connect GitHub first");
  try {
    return await fn(new GithubClient(token, deps));
  } catch (err) {
    if (err instanceof GithubAuthError) {
      await db.githubAccess.deleteMany({ where: { userId } });
      throw new HttpError(412, "GitHub access was revoked. Connect GitHub again.");
    }
    throw err;
  }
}

// ---------- connecting a GitHub account ----------

export function newOAuthState(): string {
  return randomBytes(24).toString("base64url");
}

export function authorizeUrl(state: string, redirectUri: string, deps: GithubDeps = {}): string {
  const app = oauthApp();
  if (!app) throw new HttpError(503, "GitHub isn't configured on this server");
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirectUri,
    scope: "repo",
    state,
    allow_signup: "false",
  });
  return `${oauthBase(deps)}/login/oauth/authorize?${params}`;
}

/** Trades the OAuth code for a token and stores it (sealed) for this user. */
export async function completeConnect(
  db: PrismaClient,
  userId: string,
  code: string,
  redirectUri: string,
  deps: GithubDeps = {},
): Promise<{ login: string }> {
  const app = oauthApp();
  if (!app) throw new HttpError(503, "GitHub isn't configured on this server");
  const res = await (deps.fetch ?? fetch)(`${oauthBase(deps)}/login/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; scope?: string };
  if (!res.ok || !body.access_token) throw new HttpError(400, "GitHub didn't grant access");
  const scopes = body.scope ?? "";
  if (!scopes.split(/[ ,]+/).includes("repo")) {
    throw new HttpError(400, "PairCode needs repository access to push and pull");
  }
  const gh = new GithubClient(body.access_token, deps);
  const me = await gh.request<{ id: number; login: string }>("GET", "/user");
  if (me.status !== 200 || !me.data?.login)
    throw new HttpError(502, "Couldn't read your GitHub account");
  const data = {
    githubUserId: me.data.id,
    login: me.data.login,
    sealedToken: seal(body.access_token, TOKEN_PURPOSE),
    scopes,
  };
  await db.githubAccess.upsert({ where: { userId }, update: data, create: { userId, ...data } });
  return { login: me.data.login };
}

export async function disconnectGithub(db: PrismaClient, userId: string): Promise<void> {
  await db.githubAccess.deleteMany({ where: { userId } });
}

// ---------- repositories ----------

export type RepoSummary = {
  owner: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  pushedAt: string | null;
};

export async function listRepos(
  db: PrismaClient,
  userId: string,
  deps: GithubDeps = {},
): Promise<RepoSummary[]> {
  return withClient(db, userId, deps, async (gh) => {
    type R = {
      name: string;
      private: boolean;
      default_branch: string;
      pushed_at: string | null;
      owner: { login: string };
      permissions?: { push?: boolean };
    };
    const res = await gh.request<R[]>(
      "GET",
      "/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member",
    );
    if (res.status !== 200 || !Array.isArray(res.data))
      throw new HttpError(502, "Couldn't list your repositories");
    return res.data
      .filter((r) => r.permissions?.push !== false)
      .map((r) => ({
        owner: r.owner.login,
        name: r.name,
        private: r.private,
        defaultBranch: r.default_branch,
        pushedAt: r.pushed_at,
      }));
  });
}

type Head =
  | { kind: "commit"; sha: string; treeSha: string }
  | { kind: "empty" } // the repository has no commits at all
  | { kind: "no-branch" }; // it has commits, but not on this branch

async function headOf(
  gh: GithubClient,
  owner: string,
  name: string,
  branch: string,
): Promise<Head> {
  const ref = await gh.request<{ object?: { sha: string } }>(
    "GET",
    `/repos/${owner}/${name}/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
  );
  if (ref.status === 409) return { kind: "empty" };
  if (ref.status === 404) {
    const repo = await gh.request<{ size?: number }>("GET", `/repos/${owner}/${name}`);
    if (repo.status === 404) throw new HttpError(404, "The repository is gone or you lost access");
    return { kind: "no-branch" };
  }
  const sha = ref.data?.object?.sha;
  if (ref.status !== 200 || !sha) throw new HttpError(502, "Couldn't read the branch on GitHub");
  const commit = await gh.request<{ tree?: { sha: string } }>(
    "GET",
    `/repos/${owner}/${name}/git/commits/${sha}`,
  );
  const treeSha = commit.data?.tree?.sha;
  if (commit.status !== 200 || !treeSha)
    throw new HttpError(502, "Couldn't read the latest commit");
  return { kind: "commit", sha, treeSha };
}

async function requireOwnerOf(db: PrismaClient, projectId: string, userId: string) {
  if ((await requireMember(db, projectId, userId)) !== "OWNER") throw forbidden();
}

async function requireEditorRepo(db: PrismaClient, projectId: string, userId: string) {
  if (!canEdit(await requireMember(db, projectId, userId))) throw forbidden();
  const repo = await db.projectRepo.findUnique({ where: { projectId } });
  if (!repo) throw new HttpError(409, "Connect a repository first");
  return repo;
}

export async function connectRepo(
  db: PrismaClient,
  projectId: string,
  userId: string,
  input: { owner: string; name: string; branch?: string },
  deps: GithubDeps = {},
) {
  await requireOwnerOf(db, projectId, userId);
  if (!NAME_RE.test(input.owner) || !REPO_RE.test(input.name)) {
    throw new HttpError(400, "Not a valid repository name");
  }
  if (input.branch && !BRANCH_RE.test(input.branch))
    throw new HttpError(400, "Not a valid branch name");
  return withClient(db, userId, deps, async (gh) => {
    const res = await gh.request<{
      name: string;
      owner: { login: string };
      default_branch: string;
      permissions?: { push?: boolean };
    }>("GET", `/repos/${input.owner}/${input.name}`);
    if (res.status === 404) throw new HttpError(404, "Repository not found (or no access)");
    if (res.status !== 200) throw new HttpError(502, `GitHub answered ${res.status}`);
    if (res.data.permissions?.push === false) {
      throw new HttpError(403, "You can't push to that repository");
    }
    const data = {
      owner: res.data.owner.login,
      name: res.data.name,
      branch: input.branch || res.data.default_branch,
      connectedById: userId,
      syncedSha: null,
      syncedPaths: [],
      syncedAt: null,
      pendingSha: null,
      pendingPaths: [],
    };
    await db.projectRepo.upsert({
      where: { projectId },
      update: data,
      create: { projectId, ...data },
    });
    return { owner: data.owner, name: data.name, branch: data.branch };
  });
}

/** Creates a repository on the user's account and connects the project to it. */
export async function createAndConnectRepo(
  db: PrismaClient,
  projectId: string,
  userId: string,
  input: { name: string; private: boolean },
  deps: GithubDeps = {},
) {
  await requireOwnerOf(db, projectId, userId);
  if (!REPO_RE.test(input.name) || input.name === "." || input.name === "..") {
    throw new HttpError(400, "Use letters, numbers, '.', '-' and '_' for the name");
  }
  return withClient(db, userId, deps, async (gh) => {
    const res = await gh.request<{
      name: string;
      owner: { login: string };
      default_branch: string;
    }>("POST", "/user/repos", {
      name: input.name,
      private: input.private,
      auto_init: true,
      description: "Made with PairCode",
    });
    if (res.status === 422) throw new HttpError(409, message(res.data) || "That name is taken");
    if (res.status !== 201) throw new HttpError(502, `GitHub answered ${res.status}`);
    const { owner, name } = { owner: res.data.owner.login, name: res.data.name };
    const branch = res.data.default_branch || "main";
    // The repo starts with GitHub's README commit: the project is "synced" with it (it
    // shares no paths), so the first push goes on top and keeps the README.
    const head = await headOf(gh, owner, name, branch);
    const syncedSha = head.kind === "commit" ? head.sha : null;
    const data = {
      owner,
      name,
      branch,
      connectedById: userId,
      syncedSha,
      syncedPaths: [],
      syncedAt: syncedSha ? new Date() : null,
      pendingSha: null,
      pendingPaths: [],
    };
    await db.projectRepo.upsert({
      where: { projectId },
      update: data,
      create: { projectId, ...data },
    });
    return { owner, name, branch };
  });
}

export async function disconnectRepo(db: PrismaClient, projectId: string, userId: string) {
  await requireOwnerOf(db, projectId, userId);
  await db.projectRepo.deleteMany({ where: { projectId } });
}

export async function githubStatus(db: PrismaClient, projectId: string, userId: string) {
  const role = await requireMember(db, projectId, userId);
  const [access, repo] = await Promise.all([
    db.githubAccess.findUnique({ where: { userId }, select: { login: true } }),
    db.projectRepo.findUnique({ where: { projectId } }),
  ]);
  return {
    configured: oauthApp() !== null,
    account: access ? { login: access.login } : null,
    repo: repo
      ? {
          owner: repo.owner,
          name: repo.name,
          branch: repo.branch,
          url: `https://github.com/${repo.owner}/${repo.name}/tree/${repo.branch}`,
          syncedSha: repo.syncedSha,
          syncedAt: repo.syncedAt?.toISOString() ?? null,
        }
      : null,
    canConnect: role === "OWNER",
    canSync: canEdit(role),
  };
}

// ---------- push ----------

/** Git's blob id for a text file: sha1("blob <bytes>\0<content>"). */
export function gitBlobSha(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** A Git Data API tree entry: new content, or `sha: null` to delete the path. */
type TreeEntry =
  | { path: string; mode: string; type: "blob"; content: string }
  | { path: string; mode: string; type: "blob"; sha: null };

export async function pushProject(
  db: PrismaClient,
  projectId: string,
  userId: string,
  commitMessage: string,
  deps: GithubDeps = {},
) {
  const repo = await requireEditorRepo(db, projectId, userId);
  const { owner, name, branch } = repo;
  const text = commitMessage.trim().slice(0, 2000) || "Update from PairCode";
  const { files } = await readProjectFiles(db, projectId);
  if (files.length === 0) throw new HttpError(422, "The project has no files to push");

  return withClient(db, userId, deps, async (gh) => {
    let head = await headOf(gh, owner, name, branch);
    if (head.kind === "commit" && head.sha !== repo.syncedSha) {
      throw new HttpError(
        409,
        repo.syncedSha
          ? "GitHub has commits you haven't pulled yet. Pull first, then push."
          : "This repository already has commits. Pull first so the project starts from them.",
      );
    }
    if (head.kind === "empty") {
      // The Git Data API refuses empty repositories: make the first commit with the
      // contents API (one file), then commit everything on top of it.
      const first = files[0];
      if (!first) throw new HttpError(422, "The project has no files to push");
      const put = await gh.request<{ commit?: { sha: string } }>(
        "PUT",
        `/repos/${owner}/${name}/contents/${first.path.split("/").map(encodeURIComponent).join("/")}`,
        { message: text, content: Buffer.from(first.text, "utf8").toString("base64"), branch },
      );
      if (put.status !== 201 && put.status !== 200) {
        throw new HttpError(502, message(put.data) || "Couldn't make the first commit");
      }
      head = await headOf(gh, owner, name, branch);
      if (head.kind !== "commit") throw new HttpError(502, "GitHub didn't create the branch");
    }

    // What GitHub has now, to send only what changed.
    const remote = new Map<string, { sha: string; mode: string }>();
    if (head.kind === "commit") {
      const tree = await gh.request<{
        tree?: Array<{ path: string; type: string; sha: string; mode: string }>;
        truncated?: boolean;
      }>("GET", `/repos/${owner}/${name}/git/trees/${head.treeSha}?recursive=1`);
      if (tree.status !== 200) throw new HttpError(502, "Couldn't read the repository's files");
      if (!tree.data.truncated) {
        for (const e of tree.data.tree ?? []) if (e.type === "blob") remote.set(e.path, e);
      }
    }
    const entries: TreeEntry[] = [];
    let changed = 0;
    for (const file of files) {
      const existing = remote.get(file.path);
      if (existing?.sha === gitBlobSha(file.text)) continue;
      entries.push({
        path: file.path,
        mode: existing?.mode === "100755" ? "100755" : "100644",
        type: "blob",
        content: file.text,
      });
      changed++;
    }
    const current = new Set(files.map((f) => f.path));
    let deleted = 0;
    for (const path of repo.syncedPaths) {
      const existing = remote.get(path);
      if (current.has(path) || !existing) continue;
      entries.push({ path, mode: existing.mode, type: "blob", sha: null });
      deleted++;
    }

    const paths = [...current].sort();
    if (entries.length === 0 && head.kind === "commit") {
      await db.projectRepo.update({
        where: { projectId },
        data: { syncedSha: head.sha, syncedPaths: paths, syncedAt: new Date() },
      });
      return {
        upToDate: true,
        sha: head.sha,
        url: commitUrl(owner, name, head.sha),
        changed: 0,
        deleted: 0,
      };
    }

    const tree = await gh.request<{ sha?: string }>("POST", `/repos/${owner}/${name}/git/trees`, {
      ...(head.kind === "commit" ? { base_tree: head.treeSha } : {}),
      tree: entries,
    });
    if (tree.status !== 201 || !tree.data.sha) {
      throw new HttpError(502, message(tree.data) || "GitHub refused the files");
    }
    const commit = await gh.request<{ sha?: string }>(
      "POST",
      `/repos/${owner}/${name}/git/commits`,
      {
        message: text,
        tree: tree.data.sha,
        parents: head.kind === "commit" ? [head.sha] : [],
      },
    );
    if (commit.status !== 201 || !commit.data.sha) {
      throw new HttpError(502, message(commit.data) || "GitHub refused the commit");
    }
    const sha = commit.data.sha;
    const refPath = `/repos/${owner}/${name}/git/refs`;
    const moved =
      head.kind === "commit"
        ? await gh.request("PATCH", `${refPath}/heads/${branch}`, { sha, force: false })
        : await gh.request("POST", refPath, { ref: `refs/heads/${branch}`, sha });
    if (moved.status === 422 || moved.status === 409) {
      throw new HttpError(409, "GitHub changed while you were pushing. Pull, then push again.");
    }
    if (moved.status !== 200 && moved.status !== 201) {
      throw new HttpError(502, message(moved.data) || "GitHub refused to move the branch");
    }
    await db.projectRepo.update({
      where: { projectId },
      data: { syncedSha: sha, syncedPaths: paths, syncedAt: new Date() },
    });
    return { upToDate: false, sha, url: commitUrl(owner, name, sha), changed, deleted };
  });
}

function commitUrl(owner: string, name: string, sha: string): string {
  return `https://github.com/${owner}/${name}/commit/${sha}`;
}

// ---------- pull ----------

export type PullResult =
  | { upToDate: true; sha: string }
  | {
      upToDate: false;
      sha: string;
      /** Files to create or update (all remote text files on a first pull). */
      files: Array<{ path: string; text: string }>;
      /** Paths deleted on GitHub since the last sync. */
      deleted: string[];
      skipped: Skipped[];
      skippedCount: number;
    };

export async function pullProject(
  db: PrismaClient,
  projectId: string,
  userId: string,
  deps: GithubDeps = {},
): Promise<PullResult> {
  const repo = await requireEditorRepo(db, projectId, userId);
  const { owner, name, branch } = repo;
  return withClient(db, userId, deps, async (gh) => {
    const head = await headOf(gh, owner, name, branch);
    if (head.kind === "empty") throw new HttpError(409, "The repository is empty. Push first.");
    if (head.kind === "no-branch") {
      throw new HttpError(409, `The branch "${branch}" doesn't exist yet. Push to create it.`);
    }
    if (head.sha === repo.syncedSha) return { upToDate: true, sha: head.sha };

    const zip = await gh.download(
      `/repos/${owner}/${name}/zipball/${head.sha}`,
      IMPORT_LIMITS.maxDownloadBytes,
    );
    let archive: Record<string, Uint8Array>;
    try {
      archive = unzipSync(zip);
    } catch {
      throw new HttpError(502, "GitHub sent something that isn't a zip archive");
    }
    const remotePaths = new Set(
      Object.keys(archive)
        .filter((n) => !n.endsWith("/"))
        .map((n) => n.split("/").slice(1).join("/")),
    );
    const { files, skipped } = selectFiles(archive);

    // Since the last sync, only files GitHub changed (so local work elsewhere is untouched).
    let changed: Set<string> | null = null;
    if (repo.syncedSha) {
      const cmp = await gh.request<{
        files?: Array<{ filename: string; previous_filename?: string }>;
      }>("GET", `/repos/${owner}/${name}/compare/${repo.syncedSha}...${head.sha}`);
      const list = cmp.data?.files;
      if (cmp.status === 200 && list && list.length < COMPARE_MAX_FILES) {
        changed = new Set(list.flatMap((f) => [f.filename, f.previous_filename ?? f.filename]));
      }
    }
    const result = {
      upToDate: false as const,
      sha: head.sha,
      files: changed ? files.filter((f) => changed.has(f.path)) : files,
      deleted: repo.syncedPaths.filter((p) => !remotePaths.has(p)),
      skipped: skipped.slice(0, IMPORT_LIMITS.maxReportedSkips),
      skippedCount: skipped.length,
    };
    await db.projectRepo.update({
      where: { projectId },
      data: { pendingSha: head.sha, pendingPaths: files.map((f) => f.path) },
    });
    return result;
  });
}

/** The client applied a pull: the project now matches that commit. */
export async function confirmPull(
  db: PrismaClient,
  projectId: string,
  userId: string,
  sha: string,
) {
  const repo = await requireEditorRepo(db, projectId, userId);
  if (!repo.pendingSha || repo.pendingSha !== sha) {
    throw new HttpError(409, "That pull is out of date. Pull again.");
  }
  await db.projectRepo.update({
    where: { projectId },
    data: {
      syncedSha: sha,
      syncedPaths: repo.pendingPaths,
      syncedAt: new Date(),
      pendingSha: null,
      pendingPaths: [],
    },
  });
}
