import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { createPrismaClient, type PrismaClient } from "@paircode/db";
import { FILES_MAP, LIMITS, parseFileEntry, projectRoom } from "@paircode/protocol";
import { loadStoredDoc } from "../lib/server/documents";
import { HttpError, createProject, treeEntryUpdate } from "../lib/server/projects";
import {
  exportProject,
  importFromGithub,
  parseGithubUrl,
  selectFiles,
} from "../lib/server/transfer";

describe("parseGithubUrl", () => {
  it("accepts repository links, with an optional .git and /tree/{ref}", () => {
    expect(parseGithubUrl("https://github.com/acme/widgets")).toEqual({
      owner: "acme",
      repo: "widgets",
      ref: null,
    });
    expect(parseGithubUrl(" https://github.com/acme/widgets.git/ ")).toMatchObject({
      repo: "widgets",
    });
    expect(parseGithubUrl("https://github.com/acme/widgets/tree/feature/x")).toMatchObject({
      ref: "feature/x",
    });
  });

  it("rejects anything that could point the server elsewhere", () => {
    for (const bad of [
      "http://github.com/acme/widgets",
      "https://github.com.evil.com/acme/widgets",
      "https://evil.com/github.com/acme/widgets",
      "https://user@github.com/acme/widgets",
      "https://github.com/acme",
      "https://github.com/acme/..",
      "https://github.com/acme/widgets/tree/../../x",
      "https://github.com/acme/widgets?x=1",
      "https://github.com/acme/widgets/blob/main/a.ts",
    ]) {
      expect(parseGithubUrl(bad), bad).toBeNull();
    }
  });
});

describe("selectFiles", () => {
  const text = (s: string) => strToU8(s);

  it("strips the archive's top folder, skips dependency dirs, normalises line endings", () => {
    const { files, folders, skipped } = selectFiles({
      "widgets-main/": new Uint8Array(0),
      "widgets-main/README.md": text("hi\r\nthere\r"),
      "widgets-main/src/lib/a.ts": text("export {}"),
      "widgets-main/node_modules/x/index.js": text("x"),
      "widgets-main/.git/HEAD": text("ref"),
    });
    expect(files).toEqual([
      { path: "README.md", text: "hi\nthere\n" },
      { path: "src/lib/a.ts", text: "export {}" },
    ]);
    expect(folders).toEqual(["src", "src/lib"]);
    expect(skipped).toEqual([]);
  });

  it("reports binary, non-UTF-8 and oversized files", () => {
    const { files, skipped } = selectFiles({
      "r/logo.png": new Uint8Array([0x89, 0x50, 0, 1]),
      "r/latin1.txt": new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
      "r/big.txt": new Uint8Array(LIMITS.maxDocumentBytes / 2 + 1).fill(0x61),
      "r/ok.txt": text("ok"),
    });
    expect(files.map((f) => f.path)).toEqual(["ok.txt"]);
    expect(Object.fromEntries(skipped.map((s) => [s.path, s.reason]))).toEqual({
      "logo.png": "binary",
      "latin1.txt": "not UTF-8 text",
      "big.txt": "larger than 1 MB",
    });
  });

  it("counts folders toward the entry limit", () => {
    const archive: Record<string, Uint8Array> = {};
    for (let i = 0; i < LIMITS.maxFilesPerProject; i++) {
      archive[`r/d${String(i).padStart(4, "0")}/f.ts`] = text("x");
    }
    const { files, folders, skipped } = selectFiles(archive);
    expect(files.length + folders.length).toBe(LIMITS.maxFilesPerProject);
    expect(skipped.length).toBe(LIMITS.maxFilesPerProject - files.length);
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("import and export (real Postgres)", () => {
  let db: PrismaClient;
  const run = `${process.pid}${Date.now()}`;
  const ids = { owner: "", stranger: "" };
  const projects: string[] = [];

  beforeAll(async () => {
    db = createPrismaClient(url);
    for (const [key, n] of [
      ["owner", 1],
      ["stranger", 2],
    ] as const) {
      const u = await db.user.create({
        data: { githubId: -Number(`9${n}${run.slice(-7)}`), name: key, color: "#123456" },
      });
      ids[key] = u.id;
    }
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { id: { in: projects } } });
    await db.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await db.$disconnect();
  });

  async function expectStatus(promise: Promise<unknown>, status: number) {
    await expect(promise).rejects.toSatisfy((e) => e instanceof HttpError && e.status === status);
  }

  const zipFetch = (zip: Uint8Array, seen: string[] = []): typeof fetch =>
    (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response(new Uint8Array(zip), { status: 200 });
    }) as typeof fetch;

  it("imports a repository as a new project, then exports the same files", async () => {
    const seen: string[] = [];
    const zip = zipSync({
      "widgets-dev/README.md": strToU8("# Widgets\r\n"),
      "widgets-dev/src/index.ts": strToU8("export const x = 1;\n"),
      "widgets-dev/logo.png": new Uint8Array([0, 1, 2]),
    });
    const result = await importFromGithub(
      db,
      ids.owner,
      "https://github.com/acme/widgets/tree/dev",
      zipFetch(zip, seen),
    );
    projects.push(result.projectId);
    expect(seen).toEqual(["https://codeload.github.com/acme/widgets/zip/dev"]);
    expect(result.imported).toBe(2);
    expect(result.skipped).toEqual([{ path: "logo.png", reason: "binary" }]);

    const project = await db.project.findUniqueOrThrow({ where: { id: result.projectId } });
    expect(project.name).toBe("widgets (dev)");
    const { doc: tree } = await loadStoredDoc(db, projectRoom(result.projectId));
    const entries = [...tree.getMap(FILES_MAP).values()].map(parseFileEntry);
    expect(entries.map((e) => `${e?.path}${e?.isDir ? "/" : ""}`).sort()).toEqual([
      "README.md",
      "src/",
      "src/index.ts",
    ]);

    const exported = await exportProject(db, result.projectId, ids.owner);
    expect(exported.filename).toBe("widgets-dev.zip");
    const unzipped = unzipSync(exported.zip);
    expect(new TextDecoder().decode(unzipped["README.md"])).toBe("# Widgets\n");
    expect(new TextDecoder().decode(unzipped["src/index.ts"])).toBe("export const x = 1;\n");
    expect(Object.keys(unzipped)).toContain("src/");

    await expectStatus(exportProject(db, result.projectId, ids.stranger), 404);
  });

  it("refuses bad links, missing repos, non-zips and repos without text files", async () => {
    await expectStatus(importFromGithub(db, ids.owner, "https://gitlab.com/a/b"), 400);
    const notFound = (async () => new Response("nope", { status: 404 })) as typeof fetch;
    await expectStatus(importFromGithub(db, ids.owner, "https://github.com/a/b", notFound), 404);
    await expectStatus(
      importFromGithub(db, ids.owner, "https://github.com/a/b", zipFetch(strToU8("not a zip"))),
      502,
    );
    const onlyBinary = zipSync({ "b-main/x.bin": new Uint8Array([0, 0]) });
    await expectStatus(
      importFromGithub(db, ids.owner, "https://github.com/a/b", zipFetch(onlyBinary)),
      422,
    );
  });

  it("export skips files of other projects that an editor slipped into the tree", async () => {
    const mine = await createProject(db, ids.owner, "Mine");
    const theirs = await createProject(db, ids.stranger, "Theirs");
    projects.push(mine.id, theirs.id);
    const theirFile = await db.document.findFirstOrThrow({
      where: { projectId: theirs.id, kind: "FILE" },
    });
    const update = treeEntryUpdate(theirFile.name.slice("file:".length), {
      path: "stolen.ts",
      isDir: false,
      createdBy: ids.owner,
      createdAt: Date.now(),
    });
    await db.docUpdate.create({
      data: { docName: projectRoom(mine.id), update: Buffer.from(update) },
    });
    const files = Object.keys(unzipSync((await exportProject(db, mine.id, ids.owner)).zip));
    expect(files).toEqual(["main.ts"]);
  });
});
