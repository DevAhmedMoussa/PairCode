import { expect, test, type Page } from "@playwright/test";
import { openProject, sharedProject, signIn } from "./helpers";

/** The Files | Code | Terminal panels: drag to resize, and the widths are remembered. */

async function drag(page: Page, testId: string, dx: number): Promise<void> {
  const box = await page.getByTestId(testId).boundingBox();
  if (!box) throw new Error(`${testId} is not visible`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

const width = async (page: Page, name: string) =>
  (await page.getByRole(name === "Files" ? "complementary" : "region", { name }).boundingBox())
    ?.width ?? 0;

test("panels resize by dragging and keep their widths after a reload", async ({ browser }) => {
  test.setTimeout(120_000);
  const ana = await signIn(browser, "ana");
  await ana.page.setViewportSize({ width: 1440, height: 860 });
  const projectId = await sharedProject(ana, []);
  await openProject(ana, projectId);
  const { page } = ana;

  // No terminal until something runs.
  await expect(page.getByTestId("run-panel")).toHaveCount(0);
  await expect(page.getByTestId("resize-terminal")).toHaveCount(0);

  const files = await width(page, "Files");
  await drag(page, "resize-files", 100);
  await expect.poll(() => width(page, "Files")).toBeGreaterThan(files + 80);

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByTestId("run-panel")).toBeVisible();
  const terminal = await width(page, "Run output");
  await drag(page, "resize-terminal", -120); // dragging left makes the terminal wider
  await expect.poll(() => width(page, "Run output")).toBeGreaterThan(terminal + 100);

  // Keyboard: focus the handle and use the arrows.
  const before = await width(page, "Files");
  await page.getByTestId("resize-files").focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => width(page, "Files")).toBeLessThan(before);

  const saved = await width(page, "Files");
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText("connected", { timeout: 60_000 });
  await expect.poll(() => width(page, "Files")).toBeCloseTo(saved, -1);
  await ana.context.close();
});
