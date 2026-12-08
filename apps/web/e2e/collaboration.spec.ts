import { expect, test } from "@playwright/test";
import {
  activePath,
  caretAt,
  closeAll,
  editorText,
  openProject,
  sharedProject,
  signIn,
  visibleLines,
} from "./helpers";

test("two people co-edit: each sees the other's typing within 500 ms", async ({ browser }) => {
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await Promise.all([openProject(ana, projectId), openProject(omar, projectId)]);

  // Presence: each sees the other in the bar, in main.ts.
  await expect(ana.page.getByTestId("person").filter({ hasText: "Omar" })).toContainText("main.ts");

  await caretAt(ana.page, 1);
  await ana.page.keyboard.type("const a = 1;\n");
  await expect.poll(() => editorText(omar.page), { timeout: 500 }).toContain("const a = 1;");
  await caretAt(omar.page, 1);
  await omar.page.keyboard.type("const o = 2;\n");
  await expect.poll(() => editorText(ana.page), { timeout: 500 }).toContain("const o = 2;");

  // Typing indicator shows on the other side while someone types.
  await omar.page.keyboard.type("x");
  await expect(
    ana.page.getByTestId("person").filter({ hasText: "Omar" }).getByTestId("typing"),
  ).toBeVisible();

  expect(await editorText(ana.page)).toBe(await editorText(omar.page));
  await closeAll(ana, omar);
});

test("the file tree is shared: a new file appears for everyone and opens in tabs", async ({
  browser,
}) => {
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await Promise.all([openProject(ana, projectId), openProject(omar, projectId)]);

  await ana.page.getByRole("button", { name: "New file", exact: true }).click();
  const name = ana.page.getByRole("textbox", { name: "New name" });
  await name.fill("notes.md");
  await name.press("Enter");
  await expect(ana.page.getByTestId("tab").filter({ hasText: "notes.md" })).toBeVisible();

  await expect(omar.page.getByTestId("tree-item").filter({ hasText: "notes.md" })).toBeVisible();
  await omar.page.getByTestId("tree-item").filter({ hasText: "notes.md" }).click();
  await expect(omar.page.getByTestId("tab")).toHaveCount(2);
  await closeAll(ana, omar);
});

test("follow mode: switches files and scrolls with the leader; a keypress stops it", async ({
  browser,
}) => {
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await Promise.all([openProject(ana, projectId), openProject(omar, projectId)]);

  // Ana makes a long second file.
  await ana.page.getByRole("button", { name: "New file", exact: true }).click();
  await ana.page.getByRole("textbox", { name: "New name" }).fill("long.ts");
  await ana.page.getByRole("textbox", { name: "New name" }).press("Enter");
  await expect.poll(() => activePath(ana.page)).toBe("long.ts");
  await caretAt(ana.page, 1);
  const lines = Array.from({ length: 150 }, (_, i) => `const v${i} = ${i};`).join("\n");
  await ana.page.keyboard.insertText(lines);
  await ana.page.getByTestId("tree-item").filter({ hasText: "main.ts" }).click();

  // Omar follows Ana by clicking her avatar.
  await omar.page.getByTestId("person").filter({ hasText: "Ana" }).click();
  await expect(omar.page.getByTestId("person").filter({ hasText: "Ana" })).toHaveAttribute(
    "data-following",
    "true",
  );

  // Ana switches to long.ts and jumps to the end: Omar's editor follows file and viewport.
  await ana.page.getByTestId("tree-item").filter({ hasText: "long.ts" }).click();
  await caretAt(ana.page, 1);
  await ana.page.keyboard.press("Control+End");
  await expect.poll(() => activePath(omar.page)).toBe("long.ts");
  await expect
    .poll(async () => (await visibleLines(omar.page)).last, { timeout: 5_000 })
    .toBeGreaterThan(140);

  // Any keypress of Omar's stops following, with a Resume offer.
  await omar.page.evaluate(() => window.__paircode?.editor.focus());
  await omar.page.keyboard.press("ArrowUp");
  await expect(omar.page.getByTestId("toast")).toContainText("Stopped following Ana");
  await expect(omar.page.getByRole("button", { name: "Resume" })).toBeVisible();

  // "Bring everyone here": Ana asks, Omar accepts and follows again.
  await ana.page.getByRole("button", { name: "Bring everyone here" }).click();
  await expect(omar.page.getByTestId("summon")).toContainText("Ana (dev) wants you to follow");
  await omar.page.getByRole("button", { name: "Accept" }).click();
  await expect(omar.page.getByTestId("person").filter({ hasText: "Ana" })).toHaveAttribute(
    "data-following",
    "true",
  );
  await closeAll(ana, omar);
});

test("undo reverts only my own edits, never a teammate's", async ({ browser }) => {
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await Promise.all([openProject(ana, projectId), openProject(omar, projectId)]);

  await caretAt(ana.page, 1);
  await ana.page.keyboard.type("/*ana*/");
  await expect.poll(() => editorText(omar.page)).toContain("/*ana*/");
  await caretAt(omar.page, 2);
  await omar.page.keyboard.type("/*omar*/");
  await expect.poll(() => editorText(ana.page)).toContain("/*omar*/");

  await caretAt(ana.page, 3);
  await ana.page.keyboard.press("Control+z");
  await expect.poll(() => editorText(ana.page)).not.toContain("/*ana*/");
  expect(await editorText(ana.page)).toContain("/*omar*/");
  await expect.poll(() => editorText(omar.page)).not.toContain("/*ana*/");
  expect(await editorText(omar.page)).toContain("/*omar*/");

  // A second undo has nothing of Ana's left to revert: Omar's text stays.
  await ana.page.keyboard.press("Control+z");
  await ana.page.waitForTimeout(300);
  expect(await editorText(ana.page)).toContain("/*omar*/");

  await ana.page.keyboard.press("Control+Shift+z");
  await expect.poll(() => editorText(omar.page)).toContain("/*ana*/");
  await closeAll(ana, omar);
});
