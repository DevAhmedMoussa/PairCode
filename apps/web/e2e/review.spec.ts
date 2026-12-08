import { expect, test } from "@playwright/test";
import {
  caretAt,
  closeAll,
  commentGlyphLines,
  editorText,
  openProject,
  sharedProject,
  signIn,
} from "./helpers";

/**
 * Phase 5 acceptance: a comment stays on the right line after 50 lines are inserted above
 * it; restoring a version is visible to everyone and can be undone.
 */

test("a comment stays on its line after 50 lines are inserted above it", async ({ browser }) => {
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await Promise.all([openProject(ana, projectId), openProject(omar, projectId)]);

  // Ana comments on line 2 (Ctrl+Alt+M opens the draft on the caret's line).
  await caretAt(ana.page, 2, 5);
  await ana.page.keyboard.press("Control+Alt+KeyM");
  await expect(ana.page.getByTestId("comment-draft")).toContainText("line 2");
  await ana.page.getByTestId("comment-input").fill("Explain the invite flow here");
  await ana.page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(ana.page.getByTestId("comment-thread")).toHaveAttribute("data-line", "2");
  await expect.poll(() => commentGlyphLines(ana.page)).toEqual([2]);

  // Omar gets it live (refresh broadcast), in the panel and the glyph margin.
  await omar.page.getByTestId("panel-comments").click();
  await expect(omar.page.getByTestId("comment-body")).toHaveText("Explain the invite flow here");
  await expect.poll(() => commentGlyphLines(omar.page)).toEqual([2]);

  // Omar inserts 50 lines at the very top.
  await caretAt(omar.page, 1, 1);
  const fifty = Array.from({ length: 50 }, (_, i) => `// inserted ${i + 1}`).join("\n") + "\n";
  await omar.page.keyboard.insertText(fifty);
  await expect.poll(() => editorText(ana.page)).toContain("// inserted 50");

  // The comment moved with its line, for both of them.
  for (const person of [ana, omar]) {
    await expect.poll(() => commentGlyphLines(person.page)).toEqual([52]);
    await expect(person.page.getByTestId("comment-thread")).toHaveAttribute("data-line", "52");
  }
  const line52 = (await editorText(ana.page)).split("\n")[51];
  expect(line52).toContain("Share the invite link");
  await closeAll(ana, omar);
});

test("restoring a version reaches everyone and Ctrl+Z undoes it", async ({ browser }) => {
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await Promise.all([openProject(ana, projectId), openProject(omar, projectId)]);

  await caretAt(ana.page, 3, 1);
  await ana.page.keyboard.insertText("export const version = 1;\n");
  // Named versions are built from what the sync server has saved (flushed every 500 ms).
  await ana.page.waitForTimeout(1_500);
  await ana.page.getByTestId("panel-history").click();
  await ana.page.getByTestId("version-label").fill("v1");
  await ana.page.getByRole("button", { name: "Save version" }).click();
  await expect(ana.page.getByTestId("version").filter({ hasText: "v1" })).toBeVisible();

  // Later changes, by both of them.
  await caretAt(ana.page, 4, 1);
  await ana.page.keyboard.insertText("export const later = true;\n");
  await expect.poll(() => editorText(omar.page)).toContain("later = true");
  const beforeRestore = await editorText(ana.page);

  // Ana compares with v1 and restores it.
  await ana.page.getByTestId("version").filter({ hasText: "v1" }).click();
  await expect(ana.page.getByTestId("diff-view")).toBeVisible();
  await ana.page.getByTestId("restore-version").click();
  await expect(ana.page.getByTestId("diff-view")).toBeHidden();
  await expect.poll(() => editorText(ana.page)).not.toContain("later = true");
  expect(await editorText(ana.page)).toContain("export const version = 1;");
  // Omar sees the restore.
  await expect.poll(() => editorText(omar.page)).not.toContain("later = true");

  // One Ctrl+Z in Ana's editor brings the text back, for everyone.
  await ana.page.evaluate(() => window.__paircode?.editor.focus());
  await ana.page.keyboard.press("Control+KeyZ");
  await expect.poll(() => editorText(ana.page)).toBe(beforeRestore);
  await expect.poll(() => editorText(omar.page)).toBe(beforeRestore);
  await closeAll(ana, omar);
});

test("chat: a message reaches the other person, with an unread badge", async ({ browser }) => {
  const ana = await signIn(browser, "ana");
  const vera = await signIn(browser, "vera");
  const projectId = await sharedProject(ana, [{ person: vera, role: "VIEWER" }]);
  await Promise.all([openProject(ana, projectId), openProject(vera, projectId)]);

  // Viewers can chat too.
  await vera.page.getByTestId("panel-chat").click();
  await vera.page.getByTestId("chat-input").fill("Can you explain line 2?");
  await vera.page.getByRole("button", { name: "Send" }).click();
  await expect(vera.page.getByTestId("chat-message")).toHaveCount(1);

  await expect(ana.page.getByTestId("chat-unread")).toHaveText("1");
  await ana.page.getByTestId("panel-chat").click();
  await expect(ana.page.getByTestId("chat-message")).toContainText("Can you explain line 2?");
  await expect(ana.page.getByTestId("chat-unread")).toBeHidden();
  await closeAll(ana, vera);
});
