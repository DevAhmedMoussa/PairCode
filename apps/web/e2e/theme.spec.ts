import { expect, test, type Page } from "@playwright/test";
import { openProject, sharedProject, signIn } from "./helpers";

/** One theme for every page, picked in Settings, applied live and remembered. */

const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const editorBg = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector(".monaco-editor .monaco-editor-background");
    return el ? getComputedStyle(el).backgroundColor : null;
  });

test("the theme picked in settings applies to every page and the editor", async ({ browser }) => {
  test.setTimeout(120_000);
  const ana = await signIn(browser, "ana");
  const projectId = await sharedProject(ana, []);
  const { page } = ana;

  // Dark by default, on the settings page too (it used to be light).
  await page.goto(`/p/${projectId}/settings`);
  expect(await theme(page)).toBe("dark");
  expect(await bodyBg(page)).toBe("rgb(14, 16, 18)");
  await expect(page.getByTestId("theme-dark")).toHaveAttribute("aria-checked", "true");

  // Switching is instant, and survives a reload (rendered on the server, no flash).
  await page.getByTestId("theme-focus").click();
  expect(await theme(page)).toBe("focus");
  await page.reload();
  expect(await theme(page)).toBe("focus");
  expect(await bodyBg(page)).toBe("rgb(0, 0, 0)");
  await expect(page.getByTestId("theme-focus")).toHaveAttribute("aria-checked", "true");

  // The workspace and its editor follow.
  await openProject(ana, projectId);
  expect(await theme(page)).toBe("focus");
  await expect.poll(() => editorBg(page)).toBe("rgb(0, 0, 0)");

  // Bright: light surfaces, and the editor re-themes.
  await page.goto(`/p/${projectId}/settings`);
  await page.getByTestId("theme-bright").click();
  await page.goto("/dashboard");
  expect(await theme(page)).toBe("bright");
  expect(await bodyBg(page)).toBe("rgb(236, 238, 242)");
  await openProject(ana, projectId);
  await expect.poll(() => editorBg(page)).toBe("rgb(255, 255, 255)");

  await ana.context.close();
});

test("the colour picked in settings recolours the app and is remembered", async ({ browser }) => {
  test.setTimeout(120_000);
  const ana = await signIn(browser, "ana");
  const projectId = await sharedProject(ana, []);
  const { page } = ana;
  const accent = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lagoon"));

  await page.goto(`/p/${projectId}/settings`);
  await expect(page.getByTestId("accent-green")).toHaveAttribute("aria-checked", "true");
  expect(await accent()).toBe("#5fe0b8");

  // Instant, and rendered from the cookie after a reload.
  await page.getByTestId("accent-orange").click();
  expect(await accent()).toBe("#ffa45c");
  await page.goto("/dashboard");
  expect(await accent()).toBe("#ffa45c");
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundImage)).toContain(
    "radial-gradient",
  );

  // Back to the default so other tests see mint.
  await page.goto(`/p/${projectId}/settings`);
  await page.getByTestId("accent-green").click();
  await ana.context.close();
});
