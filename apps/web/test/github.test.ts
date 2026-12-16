import { callbackUrl, isConnectCallback } from "@/app/api/github/oauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { strToU8, zipSync } from "fflate";
import { createPrismaClient, type PrismaClient } from "@paircode/db";
import { FILES_MAP, fileRoom, parseFileEntry, projectRoom } from "@paircode/protocol";
import { loadStoredDoc } from "../lib/server/documents";
import {
  completeConnect,
  connectRepo,
  confirmPull,
  createAndConnectRepo,
  gitBlobSha,
  githubStatus,
  listRepos,
  pullProject,
  pushProject,
  type GithubDeps,
} from "../lib/server/github";
import { HttpError, createFiles, treeEntryUpdate } from "../lib/server/projects";
import { open, seal } from "../lib/server/secret-box";
import { importFromGithub } from "../lib/server/transfer";
import { FakeGithub } from "./fake-github";

const SECRET = "a".repeat(48);

describe("secret-box", () => {
  it("round-trips, and refuses tampering or another secret", () => {
    const box = seal("gho_token", "github-token", SECRET);
    expect(box).not.toContain("gho_token");
    expect(open(box, "github-token", SECRET)).toBe("gho_token");
    expect(open(box, "other-purpose", SECRET)).toBeNull();
    expect(open(box, "github-token", "b".repeat(48))).toBeNull();
    const [v, iv, tag, data] = box.split(".");
    const flipped = `${v}.${iv}.${tag}.${(data ?? "").replace(/^./, (c) => (c === "A" ? "B" : "A"))}`;
    expect(open(flipped, "github-token", SECRET)).toBeNull();
  });

  it("computes git blob ids like git does", () => {
    // `printf 'hello\n' | git hash-object --stdin`
    expect(gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("GitHub push and pull (real Postgres, fake GitHub)", () => {
  let db: PrismaClient;
  const run = `${process.pid}${Date.now()}`;
  const ids = { owner: "", editor: "", stranger: "" };
  const projects: string[] = [];
  const env = { ...process.env };

  beforeAll(async () => {
    process.env.AUTH_SECRET = SECRET;
    process.env.AUTH_GITHUB_ID = "client-id";
    process.env.AUTH_GITHUB_SECRET = "client-secret";
    db = createPrismaClient(url);
    for (const [key, n] of [
      ["owner", 1],
      ["editor", 2],
      ["stranger", 3],
    ] as const) {
      const u = await db.user.create({
        data: { githubId: -Number(`8${n}${run.slice(-7)}`), name: key, color: "#123456" },
      });
      ids[key] = u.id;
    }
  });

  afterAll(async () => {
    process.env = env;
    await db.project.deleteMany({ where: { id: { in: projects } } });
    await db.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await db.$disconnect();
  });

  async function expectStatus(promise: Promise<unknown>, status: number) {
    await expect(promise).rejects.toSatisfy((e) => e instanceof HttpError && e.status === status);
  }

  /** A project with these files (made through the GitHub import with a canned zip). */
  async function project(files: Record<string, string>): Promise<string> {
    const zip = zipSync(
      Object.fromEntries(Object.entries(files).map(([p, t]) => [`seed-main/${p}`, strToU8(t)])),
    );
    const fetchZip = (async () => new Response(new Uint8Array(zip))) as typeof fetch;
    const { projectId } = await importFromGithub(
      db,
      ids.owner,
      "https://github.com/x/seed",
      fetchZip,
    );
    projects.push(projectId);
    await db.projectMember.create({ data: { projectId, userId: ids.editor, role: "EDITOR" } });
    return projectId;
  }

  async function tree(projectId: string): Promise<Map<string, string>> {
    const { doc } = await loadStoredDoc(db, projectRoom(projectId));
    const out = new Map<string, string>();
    for (const [id, v] of doc.getMap(FILES_MAP).entries()) {
      const e = parseFileEntry(v);
      if (e && !e.isDir) out.set(e.path, id);
    }
    return out;
  }

  /** What the sync server would persist after someone edits / deletes / creates files. */
  async function edit(projectId: string, changes: Record<string, string | null>) {
    const paths = await tree(projectId);
    for (const [path, text] of Object.entries(changes)) {
      const id = paths.get(path);
      if (text === null) {
        if (!id) continue;
        const { doc } = await loadStoredDoc(db, projectRoom(projectId));
        const sv = Y.encodeStateVector(doc);
        doc.getMap(FILES_MAP).delete(id);
        await db.docUpdate.create({
          data: {
            docName: projectRoom(projectId),
            update: Buffer.from(Y.encodeStateAsUpdate(doc, sv)),
          },
        });
        continue;
      }
      let fileId = id;
      if (!fileId) {
        [fileId] = (await createFiles(db, projectId, ids.owner, 1)).fileIds;
        const update = treeEntryUpdate(fileId as string, {
          path,
          isDir: false,
          createdBy: ids.owner,
          createdAt: Date.now(),
        });
        await db.docUpdate.create({
          data: { docName: projectRoom(projectId), update: Buffer.from(update) },
        });
      }
      const name = fileRoom(fileId as string);
      const { doc } = await loadStoredDoc(db, name);
      const sv = Y.encodeStateVector(doc);
      const t = doc.getText("content");
      doc.transact(() => {
        t.delete(0, t.length);
        t.insert(0, text);
      });
      await db.docUpdate.create({
        data: { docName: name, update: Buffer.from(Y.encodeStateAsUpdate(doc, sv)) },
      });
    }
  }

  async function connectAccount(gh: FakeGithub, userId: string) {
    const deps: GithubDeps = {
      fetch: gh.fetch,
      apiUrl: "https://api.test",
      oauthUrl: "https://gh.test",
    };
    await completeConnect(db, userId, "good-code", "http://localhost/cb", deps);
    return deps;
  }

  it("Connect GitHub stores a sealed token, and requires the repo scope", async () => {
    const gh = new FakeGithub();
    const deps = await connectAccount(gh, ids.owner);
    const access = await db.githubAccess.findUniqueOrThrow({ where: { userId: ids.owner } });
    expect(access.login).toBe("octo");
    expect(access.sealedToken).not.toContain(gh.token);
    expect(open(access.sealedToken, "github-token")).toBe(gh.token);

    gh.scope = "read:user";
    await expectStatus(completeConnect(db, ids.editor, "good-code", "http://x/cb", deps), 400);
    await expectStatus(completeConnect(db, ids.editor, "bad-code", "http://x/cb", deps), 400);
  });

  it("only the owner connects; repositories without push access are refused", async () => {
    const gh = new FakeGithub();
    const deps = await connectAccount(gh, ids.owner);
    await connectAccount(gh, ids.editor);
    gh.addRepo("ours");
    gh.addRepo("readonly", { canPush: false });
    const id = await project({ "a.ts": "a\n" });
    await expectStatus(connectRepo(db, id, ids.editor, { owner: "octo", name: "ours" }, deps), 403);
    await expectStatus(
      connectRepo(db, id, ids.stranger, { owner: "octo", name: "ours" }, deps),
      404,
    );
    await expectStatus(
      connectRepo(db, id, ids.owner, { owner: "octo", name: "readonly" }, deps),
      403,
    );
    await expectStatus(
      connectRepo(db, id, ids.owner, { owner: "octo", name: "missing" }, deps),
      404,
    );
    await expectStatus(connectRepo(db, id, ids.owner, { owner: "../x", name: "ours" }, deps), 400);
    expect((await listRepos(db, ids.owner, deps)).map((r) => r.name)).toEqual(["ours"]);
    await connectRepo(db, id, ids.owner, { owner: "octo", name: "ours" }, deps);
    const status = await githubStatus(db, id, ids.editor);
    expect(status.repo).toMatchObject({
      owner: "octo",
      name: "ours",
      branch: "main",
      syncedSha: null,
    });
    expect(status).toMatchObject({ canConnect: false, canSync: true, account: { login: "octo" } });
  });

  it("push: first commit to an empty repo, then only changes and deletions", async () => {
    const gh = new FakeGithub();
    const deps = await connectAccount(gh, ids.owner);
    await connectAccount(gh, ids.editor);
    gh.addRepo("empty");
    const id = await project({
      "main.py": "print(1)\n",
      "lib/util.py": "x = 1\n",
      "notes.md": "# hi\n",
    });
    await connectRepo(db, id, ids.owner, { owner: "octo", name: "empty" }, deps);

    const first = await pushProject(db, id, ids.editor, "First version", deps);
    expect(first.upToDate).toBe(false);
    expect(gh.filesAt("empty")).toEqual({
      "main.py": "print(1)\n",
      "lib/util.py": "x = 1\n",
      "notes.md": "# hi\n",
    });

    expect((await pushProject(db, id, ids.editor, "again", deps)).upToDate).toBe(true);

    gh.calls.length = 0;
    await edit(id, { "main.py": "print(2)\n", "notes.md": null, "new.ts": "export {};\n" });
    const second = await pushProject(db, id, ids.editor, "Second", deps);
    expect(second).toMatchObject({ upToDate: false, changed: 2, deleted: 1 });
    expect(gh.filesAt("empty")).toEqual({
      "main.py": "print(2)\n",
      "lib/util.py": "x = 1\n",
      "new.ts": "export {};\n",
    });
    expect(gh.commits.get(second.sha)?.message).toBe("Second");
    expect(gh.calls).not.toContain("PUT /repos/octo/empty/contents/main.py");
  });

  it("push is refused while GitHub has unpulled commits; pull brings only those changes", async () => {
    const gh = new FakeGithub();
    const deps = await connectAccount(gh, ids.owner);
    gh.addRepo("shared", {
      files: { "app.py": "v1\n", "keep.py": "k\n", "gone.py": "g\n", "logo.png": "\u0000PNG" },
    });
    const id = await project({ "scratch.py": "local only\n" });
    await connectRepo(db, id, ids.owner, { owner: "octo", name: "shared" }, deps);

    // Existing history and never synced: start from the repository.
    await expectStatus(pushProject(db, id, ids.owner, "x", deps), 409);
    const firstPull = await pullProject(db, id, ids.owner, deps);
    if (firstPull.upToDate) throw new Error("expected changes");
    expect(firstPull.files.map((f) => f.path).sort()).toEqual(["app.py", "gone.py", "keep.py"]);
    expect(firstPull.skippedCount).toBe(1); // logo.png is binary
    await edit(id, Object.fromEntries(firstPull.files.map((f) => [f.path, f.text])));
    await confirmPull(db, id, ids.owner, firstPull.sha);

    // Someone pushes to GitHub directly.
    gh.commitDirect("shared", { "app.py": "v2\n", "gone.py": null });
    await expectStatus(pushProject(db, id, ids.owner, "mine", deps), 409);
    const pull = await pullProject(db, id, ids.owner, deps);
    if (pull.upToDate) throw new Error("expected changes");
    expect(pull.files).toEqual([{ path: "app.py", text: "v2\n" }]);
    expect(pull.deleted).toEqual(["gone.py"]);
    await expectStatus(confirmPull(db, id, ids.owner, "0".repeat(40)), 409);
    await edit(id, { "app.py": "v2\n", "gone.py": null });
    await confirmPull(db, id, ids.owner, pull.sha);
    expect((await pullProject(db, id, ids.owner, deps)).upToDate).toBe(true);

    // Now pushing works, and files the project never held (logo.png) are kept.
    await edit(id, { "keep.py": "k2\n" });
    const pushed = await pushProject(db, id, ids.owner, "Local work", deps);
    expect(pushed.upToDate).toBe(false);
    expect(gh.filesAt("shared")).toEqual({
      "app.py": "v2\n",
      "keep.py": "k2\n",
      "logo.png": "\u0000PNG",
      "scratch.py": "local only\n",
    });
  });

  it("a created repository keeps GitHub's README; a revoked token asks to reconnect", async () => {
    const gh = new FakeGithub();
    const deps = await connectAccount(gh, ids.owner);
    const id = await project({ "index.js": "console.log(1)\n" });
    await expectStatus(
      createAndConnectRepo(db, id, ids.editor, { name: "x", private: true }, deps),
      403,
    );
    const repo = await createAndConnectRepo(
      db,
      id,
      ids.owner,
      { name: "fresh", private: true },
      deps,
    );
    expect(repo).toEqual({ owner: "octo", name: "fresh", branch: "main" });
    await pushProject(db, id, ids.owner, "Hello", deps);
    expect(Object.keys(gh.filesAt("fresh")).sort()).toEqual(["README.md", "index.js"]);

    gh.revoked = true;
    await expectStatus(pushProject(db, id, ids.owner, "x", deps), 412);
    expect(await db.githubAccess.findUnique({ where: { userId: ids.owner } })).toBeNull();
  });
});

describe("OAuth callback address", () => {
  // Behind Render's proxy the request URL is the container's own address.
  const inContainer = (headers: Record<string, string> = {}) =>
    new Request("http://0.0.0.0:10000/api/github/connect", { headers });

  it("uses the configured site URL, never the container's address", () => {
    expect(callbackUrl(inContainer(), { AUTH_URL: "https://paircode-web.onrender.com/" })).toBe(
      "https://paircode-web.onrender.com/api/auth/callback/github",
    );
    expect(
      callbackUrl(inContainer(), {
        APP_ORIGIN: "https://code.example.com",
        AUTH_URL: "https://paircode-web.onrender.com",
      }),
    ).toBe("https://code.example.com/api/auth/callback/github");
  });

  it("falls back to the proxy's forwarded host, then the request itself", () => {
    const proxied = inContainer({
      "x-forwarded-host": "paircode-web.onrender.com",
      "x-forwarded-proto": "https",
    });
    expect(callbackUrl(proxied, {})).toBe(
      "https://paircode-web.onrender.com/api/auth/callback/github",
    );
    expect(callbackUrl(new Request("http://localhost:3000/x"), {})).toBe(
      "http://localhost:3000/api/auth/callback/github",
    );
  });
});

describe("the shared GitHub callback", () => {
  const at = (query: string) => new URL(`https://site.test/api/auth/callback/github?${query}`);

  it("is Connect only when GitHub returns the state from our Connect cookie", () => {
    const cookie = "s3cr3tstate./p/abc";
    expect(isConnectCallback(at("code=c&state=s3cr3tstate"), cookie)).toBe(true);
    expect(isConnectCallback(at("error=access_denied&state=s3cr3tstate"), cookie)).toBe(true);
  });

  it("leaves every other request to sign-in", () => {
    expect(isConnectCallback(at("code=c&state=authjs-state"), "s3cr3tstate./p/abc")).toBe(false);
    expect(isConnectCallback(at("code=c&state=s3cr3tstate"), undefined)).toBe(false);
    expect(isConnectCallback(at("code=c"), "s3cr3tstate./p/abc")).toBe(false);
    expect(isConnectCallback(at("code=c&state="), ".")).toBe(false);
    const elsewhere = new URL("https://site.test/api/auth/callback/google?state=s3cr3tstate");
    expect(isConnectCallback(elsewhere, "s3cr3tstate./p/abc")).toBe(false);
  });
});
