import { expect, test, type Page } from "@playwright/test";
import { activePath, openProject, sharedProject, signIn } from "./helpers";

/**
 * The code runner and diagnostics (ADR 0008): code runs in a sandboxed iframe + worker in
 * the browser of whoever presses Run, can't reach our API or the page, and is stopped by
 * the time limit. Python needs Pyodide from the CDN (first load takes a few seconds).
 */

async function newFile(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "New file", exact: true }).click();
  const input = page.getByRole("textbox", { name: "New name" });
  await input.fill(name);
  await input.press("Enter");
  await expect.poll(() => activePath(page)).toBe(name);
}

function setText(page: Page, text: string): Promise<void> {
  return page.evaluate((t) => {
    (
      window as unknown as { __paircode: { editor: { getModel(): { setValue(v: string): void } } } }
    ).__paircode.editor
      .getModel()
      .setValue(t);
  }, text);
}

function markers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    type M = { startLineNumber: number; message: string };
    const c = (
      window as unknown as {
        __paircode: {
          editor: { getModel(): { uri: unknown } };
          monaco: { editor: { getModelMarkers(f: { resource: unknown }): M[] } };
        };
      }
    ).__paircode;
    return c.monaco.editor
      .getModelMarkers({ resource: c.editor.getModel().uri })
      .map((m) => `${m.startLineNumber}: ${m.message}`);
  });
}

async function run(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByTestId("run-panel")).toBeVisible();
}

const output = (page: Page) => page.getByTestId("run-output");
const status = (page: Page) => page.getByTestId("run-status");

test("Python: pyflakes squiggles (cout << 'hi'), then a sandboxed run", async ({ browser }) => {
  test.setTimeout(180_000);
  const ana = await signIn(browser, "ana");
  const projectId = await sharedProject(ana, []);
  await openProject(ana, projectId);
  await newFile(ana.page, "main.py");

  // Valid Python syntax (a shift), but `cout` doesn't exist: pyflakes flags it.
  await setText(ana.page, 'print("hi")\ncout<<"hi";\n');
  await expect
    .poll(() => markers(ana.page), { timeout: 90_000 })
    .toContain("2: undefined name 'cout'");

  await setText(
    ana.page,
    'import sys\nprint("hello from python", sum(range(10)))\nprint("oops", file=sys.stderr)\n',
  );
  await expect.poll(() => markers(ana.page), { timeout: 30_000 }).toEqual([]);
  await run(ana.page);
  await expect(output(ana.page)).toContainText("hello from python 45", { timeout: 90_000 });
  await expect(output(ana.page)).toContainText("oops");
  await expect(status(ana.page)).toContainText("Finished");

  // A Python exception shows its traceback.
  await setText(ana.page, "def f():\n    return 1 / 0\nf()\n");
  await run(ana.page);
  await expect(output(ana.page)).toContainText("ZeroDivisionError", { timeout: 60_000 });
  await expect(output(ana.page)).toContainText('File "main.py", line 2, in f');
  await expect(output(ana.page)).not.toContainText("_pyodide"); // only the user's frames
  await expect(status(ana.page)).toContainText("error");
  await ana.context.close();
});

test("TypeScript: squiggles, compile and run; JavaScript is type-checked too", async ({
  browser,
}) => {
  const ana = await signIn(browser, "ana");
  const projectId = await sharedProject(ana, []);
  await openProject(ana, projectId); // main.ts is open

  await setText(ana.page, 'const n: number = 41;\nconsole.log("answer", n + 1);\n');
  await run(ana.page);
  await expect(output(ana.page)).toContainText("answer 42");
  await expect(status(ana.page)).toContainText("Finished");

  await newFile(ana.page, "app.js");
  await setText(ana.page, 'cout << "hi";\n');
  await expect
    .poll(() => markers(ana.page), { timeout: 30_000 })
    .toContain("1: Cannot find name 'cout'.");
  await ana.context.close();
});

test("the sandbox: no API, no page access, and infinite loops are stopped", async ({ browser }) => {
  const ana = await signIn(browser, "ana");
  const projectId = await sharedProject(ana, []);
  await openProject(ana, projectId);
  await newFile(ana.page, "probe.js");

  // Hostile code: try our API (with and without the page's origin), another host, the DOM.
  await setText(
    ana.page,
    `const tries = {
  api: "http://localhost:3000/api/projects",
  other: "https://example.com/",
};
for (const [name, url] of Object.entries(tries)) {
  try {
    const r = await fetch(url, { credentials: "include" });
    console.log(name, "REACHED", r.status);
  } catch {
    console.log(name, "blocked");
  }
}
console.log("document", typeof document, "cookie", typeof document === "undefined" ? "none" : document.cookie);
`,
  );
  await run(ana.page);
  await expect(status(ana.page)).toContainText("Finished");
  await expect(output(ana.page)).toContainText("api blocked");
  await expect(output(ana.page)).toContainText("other blocked");
  await expect(output(ana.page)).toContainText("document undefined cookie none");
  await expect(output(ana.page)).not.toContainText("REACHED");

  // The sandbox frame has an opaque origin: the page can't reach into it, nor it into us.
  const frameOpen = await ana.page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>("iframe[sandbox]");
    if (!frame) return "no frame";
    try {
      return frame.contentDocument === null ? "opaque" : "readable";
    } catch {
      return "opaque";
    }
  });
  expect(frameOpen).toBe("opaque");

  // An infinite loop runs in a worker: the editor stays responsive and the time limit kills it.
  await setText(ana.page, "while (true) {}\n");
  await run(ana.page);
  await expect(status(ana.page)).toContainText("Running");
  await setText(ana.page, "while (true) {} // still typing\n"); // the page isn't frozen
  await expect(status(ana.page)).toContainText("time limit", { timeout: 20_000 });

  // Stop works too.
  await run(ana.page);
  await expect(status(ana.page)).toContainText("Running");
  await ana.page.getByRole("button", { name: "■ Stop" }).click();
  await expect(status(ana.page)).toHaveText("Stopped");
  await ana.context.close();
});
