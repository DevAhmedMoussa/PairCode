import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

export type DevUser = "ana" | "omar" | "vera";
const NAMES: Record<DevUser, string> = { ana: "Ana (dev)", omar: "Omar (dev)", vera: "Vera (dev)" };
const ORIGIN = "http://localhost:3000";

export type Person = { context: BrowserContext; page: Page };

/** A fresh browser context (own cookies and IndexedDB), signed in as a dev user. */
export async function signIn(browser: Browser, user: DevUser): Promise<Person> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: NAMES[user] }).click();
  await page.waitForURL("**/dashboard");
  return { context, page };
}

/** Creates a project as `owner` and lets `others` join it with the given role. */
export async function sharedProject(
  owner: Person,
  others: Array<{ person: Person; role: "EDITOR" | "VIEWER" }>,
): Promise<string> {
  const headers = { origin: ORIGIN };
  const created = await owner.page.request.post("/api/projects", {
    headers,
    data: { name: `E2E ${Date.now()}` },
  });
  expect(created.ok()).toBe(true);
  const { project } = (await created.json()) as { project: { id: string } };
  for (const { person, role } of others) {
    const invite = await owner.page.request.post(`/api/projects/${project.id}/invites`, {
      headers,
      data: { role },
    });
    const { invite: inv } = (await invite.json()) as { invite: { token: string } };
    const accepted = await person.page.request.post(`/api/invites/${inv.token}/accept`, {
      headers,
    });
    expect(accepted.ok()).toBe(true);
  }
  return project.id;
}

/** Opens the project page and waits until the editor is connected with a file showing. */
export async function openProject(person: Person, projectId: string): Promise<void> {
  await person.page.goto(`/p/${projectId}`);
  await expect(person.page.getByTestId("status")).toHaveText("connected", { timeout: 60_000 });
  await expect(person.page.getByTestId("tab").first()).toBeVisible();
  await expect.poll(() => editorText(person.page)).not.toBe("");
}

type Exposed = {
  editor: {
    getModel(): { getValue(): string; getLineCount(): number } | null;
    getVisibleRanges(): Array<{ startLineNumber: number; endLineNumber: number }>;
    setPosition(p: { lineNumber: number; column: number }): void;
    focus(): void;
  };
  getState(): { activeId: string | null; following: string | null };
  pathOf(id: string | null): string | null;
};

declare global {
  interface Window {
    __paircode?: Exposed;
  }
}

export function editorText(page: Page): Promise<string> {
  return page.evaluate(() => window.__paircode?.editor.getModel()?.getValue() ?? "");
}

export function activePath(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const c = window.__paircode;
    return c ? c.pathOf(c.getState().activeId) : null;
  });
}

export function visibleLines(page: Page): Promise<{ first: number; last: number }> {
  return page.evaluate(() => {
    const ranges = window.__paircode?.editor.getVisibleRanges() ?? [];
    return { first: ranges[0]?.startLineNumber ?? 0, last: ranges.at(-1)?.endLineNumber ?? 0 };
  });
}

/** Puts the caret at a line/column and focuses the editor, ready for keyboard typing. */
export async function caretAt(page: Page, lineNumber: number, column = 1): Promise<void> {
  await page.evaluate(
    ({ lineNumber, column }) => {
      window.__paircode?.editor.setPosition({ lineNumber, column });
      window.__paircode?.editor.focus();
    },
    { lineNumber, column },
  );
}

export async function closeAll(...people: Person[]): Promise<void> {
  await Promise.all(people.map((p) => p.context.close()));
}

/** Lines (1-based) of the comment markers in the editor's glyph margin. */
export function commentGlyphLines(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    type Decorated = {
      getAllDecorations(): Array<{
        range: { startLineNumber: number };
        options: { glyphMarginClassName?: string | null };
      }>;
    };
    const model = window.__paircode?.editor.getModel() as unknown as Decorated | null;
    return (model?.getAllDecorations() ?? [])
      .filter((d) => d.options.glyphMarginClassName?.includes("pc-comment-glyph"))
      .map((d) => d.range.startLineNumber)
      .sort((a, b) => a - b);
  });
}
