import { createHash, randomBytes } from "node:crypto";
import { strToU8, zipSync } from "fflate";

/**
 * An in-memory GitHub, just big enough for lib/server/github.ts: OAuth token exchange,
 * /user, repositories, refs, commits, trees (with base_tree and deletions), the contents
 * API for a first commit, zipballs and compare. Files are text.
 */

type Files = Map<string, string>;
type Commit = { sha: string; tree: Files; parent: string | null; message: string };
type Repo = {
  owner: string;
  name: string;
  private: boolean;
  canPush: boolean;
  branches: Map<string, string>;
  defaultBranch: string;
};

const blobSha = (text: string) => {
  const bytes = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
};
const hex = () => randomBytes(20).toString("hex");
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export class FakeGithub {
  readonly token = `gho_${hex()}`;
  readonly login = "octo";
  scope = "repo";
  revoked = false;
  readonly repos = new Map<string, Repo>();
  readonly commits = new Map<string, Commit>();
  private readonly trees = new Map<string, Files>();
  readonly calls: string[] = [];

  addRepo(name: string, opts: { canPush?: boolean; files?: Record<string, string> } = {}): Repo {
    const repo: Repo = {
      owner: this.login,
      name,
      private: true,
      canPush: opts.canPush ?? true,
      branches: new Map(),
      defaultBranch: "main",
    };
    this.repos.set(`${this.login}/${name}`, repo);
    if (opts.files) this.commitDirect(name, opts.files, "initial");
    return repo;
  }

  /** Someone commits on GitHub directly (full file set, or a patch with null = delete). */
  commitDirect(name: string, patch: Record<string, string | null>, message = "on GitHub"): string {
    const repo = this.repos.get(`${this.login}/${name}`);
    if (!repo) throw new Error("no repo");
    const head = repo.branches.get(repo.defaultBranch) ?? null;
    const tree = new Map(head ? this.commits.get(head)?.tree : []);
    for (const [p, t] of Object.entries(patch)) {
      if (t === null) tree.delete(p);
      else tree.set(p, t);
    }
    const sha = this.newCommit(tree, head, message);
    repo.branches.set(repo.defaultBranch, sha);
    return sha;
  }

  filesAt(name: string): Record<string, string> {
    const repo = this.repos.get(`${this.login}/${name}`);
    const head = repo?.branches.get(repo.defaultBranch);
    return Object.fromEntries(head ? (this.commits.get(head)?.tree ?? []) : []);
  }

  private treeSha(tree: Files): string {
    const sha = createHash("sha1")
      .update(JSON.stringify([...tree].sort()))
      .digest("hex");
    this.trees.set(sha, new Map(tree));
    return sha;
  }

  private newCommit(tree: Files, parent: string | null, message: string): string {
    const sha = hex();
    this.commits.set(sha, { sha, tree: new Map(tree), parent, message });
    return sha;
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    this.calls.push(`${method} ${url.pathname}`);

    if (url.pathname === "/login/oauth/access_token") {
      return body.code === "good-code"
        ? json(200, { access_token: this.token, scope: this.scope, token_type: "bearer" })
        : json(200, { error: "bad_verification_code" });
    }
    const auth = new Headers(init?.headers).get("authorization");
    if (this.revoked || auth !== `Bearer ${this.token}`)
      return json(401, { message: "Bad credentials" });

    if (method === "GET" && url.pathname === "/user")
      return json(200, { id: 4242, login: this.login });
    if (url.pathname === "/user/repos") {
      if (method === "POST") {
        const name = String(body.name);
        if (this.repos.has(`${this.login}/${name}`))
          return json(422, { message: "name already exists" });
        const repo = this.addRepo(name, {});
        if (body.auto_init)
          this.commitDirect(name, { "README.md": `# ${name}\n` }, "Initial commit");
        return json(201, {
          name,
          owner: { login: repo.owner },
          default_branch: repo.defaultBranch,
        });
      }
      return json(
        200,
        [...this.repos.values()].map((r) => ({
          name: r.name,
          private: r.private,
          default_branch: r.defaultBranch,
          pushed_at: null,
          owner: { login: r.owner },
          permissions: { push: r.canPush },
        })),
      );
    }

    const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    const repo = m ? this.repos.get(`${m[1]}/${m[2]}`) : undefined;
    if (!m || !repo) return json(404, { message: "Not Found" });
    const rest = decodeURIComponent(m[3] ?? "");
    const empty = repo.branches.size === 0;

    if (rest === "" && method === "GET") {
      return json(200, {
        name: repo.name,
        owner: { login: repo.owner },
        default_branch: repo.defaultBranch,
        permissions: { push: repo.canPush },
      });
    }
    let r: RegExpExecArray | null;
    if ((r = /^\/git\/ref\/heads\/(.+)$/.exec(rest)) && method === "GET") {
      if (empty) return json(409, { message: "Git Repository is empty." });
      const sha = repo.branches.get(r[1] ?? "");
      return sha ? json(200, { object: { sha } }) : json(404, { message: "Not Found" });
    }
    if ((r = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const c = this.commits.get(r[1] ?? "");
      return c ? json(200, { sha: c.sha, tree: { sha: this.treeSha(c.tree) } }) : json(404, {});
    }
    if ((r = /^\/git\/trees\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const t = this.trees.get(r[1] ?? "");
      if (!t) return json(404, {});
      return json(200, {
        truncated: false,
        tree: [...t].map(([path, text]) => ({
          path,
          type: "blob",
          mode: "100644",
          sha: blobSha(text),
        })),
      });
    }
    if (rest === "/git/trees" && method === "POST") {
      if (empty) return json(409, { message: "Git Repository is empty." });
      const base = body.base_tree ? this.trees.get(String(body.base_tree)) : undefined;
      const tree = new Map(base ?? []);
      for (const e of body.tree as Array<{ path: string; content?: string; sha?: null }>) {
        if (e.sha === null) {
          if (!tree.has(e.path)) return json(422, { message: `path ${e.path} not found` });
          tree.delete(e.path);
        } else tree.set(e.path, e.content ?? "");
      }
      return json(201, { sha: this.treeSha(tree) });
    }
    if (rest === "/git/commits" && method === "POST") {
      const tree = this.trees.get(String(body.tree));
      if (!tree) return json(422, {});
      const parents = body.parents as string[];
      return json(201, { sha: this.newCommit(tree, parents[0] ?? null, String(body.message)) });
    }
    if ((r = /^\/git\/refs\/heads\/(.+)$/.exec(rest)) && method === "PATCH") {
      const current = repo.branches.get(r[1] ?? "");
      const next = this.commits.get(String(body.sha));
      if (!current || !next) return json(422, {});
      if (next.parent !== current) return json(422, { message: "Update is not a fast forward" });
      repo.branches.set(r[1] ?? "", next.sha);
      return json(200, { object: { sha: next.sha } });
    }
    if (rest === "/git/refs" && method === "POST") {
      repo.branches.set(String(body.ref).replace("refs/heads/", ""), String(body.sha));
      return json(201, {});
    }
    if ((r = /^\/contents\/(.+)$/.exec(rest)) && method === "PUT") {
      const text = Buffer.from(String(body.content), "base64").toString("utf8");
      const sha = this.newCommit(new Map([[r[1] ?? "", text]]), null, String(body.message));
      repo.branches.set(String(body.branch ?? repo.defaultBranch), sha);
      return json(201, { commit: { sha } });
    }
    if ((r = /^\/zipball\/([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const c = this.commits.get(r[1] ?? "");
      if (!c) return json(404, {});
      const prefix = `${repo.owner}-${repo.name}-${c.sha.slice(0, 7)}/`;
      const zip = zipSync(
        Object.fromEntries([...c.tree].map(([p, t]) => [prefix + p, strToU8(t)])),
      );
      return new Response(new Uint8Array(zip), { status: 200 });
    }
    if ((r = /^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(rest)) && method === "GET") {
      const a = this.commits.get(r[1] ?? "")?.tree;
      const b = this.commits.get(r[2] ?? "")?.tree;
      if (!a || !b) return json(404, {});
      const files = [...new Set([...a.keys(), ...b.keys()])]
        .filter((p) => a.get(p) !== b.get(p))
        .map((filename) => ({ filename }));
      return json(200, { files });
    }
    return json(404, { message: `fake: no route for ${method} ${rest}` });
  };
}
