import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { editorText, openProject, sharedProject, signIn } from "./helpers";

/**
 * Upload from the user's computer: a folder goes in through the same sync rooms as typing,
 * and appears for everyone in the project at once, with its contents.
 */
test("Ana uploads a folder; Omar sees its files and their text live", async ({ browser }) => {
  test.setTimeout(120_000);
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await openProject(ana, projectId);
  await openProject(omar, projectId);

  await ana.page.getByTestId("upload-files").setInputFiles([
    { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Plan\r\n") },
    { name: "logo.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71, 0, 0]) },
  ]);
  await expect(ana.page.getByText("1 file added, 1 skipped (logo.png: binary)")).toBeVisible();

  // A real folder on disk, through the folder picker (OS temp dir: never under apps/web).
  const dir = await mkdtemp(path.join(tmpdir(), "paircode-upload-"));
  const game = path.join(dir, "game");
  await mkdir(path.join(game, "lib"), { recursive: true });
  await mkdir(path.join(game, "node_modules", "dep"), { recursive: true });
  await writeFile(path.join(game, "main.py"), 'print("hi from the upload")\n');
  await writeFile(path.join(game, "lib", "score.py"), "def score(): return 1\n");
  await writeFile(path.join(game, "node_modules", "dep", "index.js"), "skipped\n");
  await ana.page.getByTestId("upload-folder").setInputFiles(game);
  await expect(ana.page.getByText("2 files added")).toBeVisible();

  const tree = omar.page.getByTestId("file-tree");
  await expect(tree.locator('[data-path="notes.md"]')).toBeVisible();
  await expect(tree.locator('[data-path="game"]')).toBeVisible();
  await expect(tree.locator('[data-path="game/lib"]')).toBeVisible();
  await tree.locator('[data-path="game/main.py"]').click();
  await expect.poll(() => editorText(omar.page)).toBe('print("hi from the upload")\n');
  await tree.locator('[data-path="notes.md"]').click();
  await expect.poll(() => editorText(omar.page)).toBe("# Plan\n");

  await expect(tree.locator('[data-path="game/lib/score.py"]')).toBeVisible();
  await expect(tree.locator('[data-path^="game/node_modules"]')).toHaveCount(0);
  await ana.context.close();
  await omar.context.close();
});
