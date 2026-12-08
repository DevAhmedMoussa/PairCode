import { expect, test } from "@playwright/test";
import { caretAt, closeAll, editorText, openProject, sharedProject, signIn } from "./helpers";

/**
 * Spec user story: "I keep typing during a 20-second drop and my edits appear for everyone
 * when I reconnect." Omar goes offline (Playwright cuts the context's network), both keep
 * typing for 20 s, then Omar comes back: both end with the same text containing everything.
 */
test("20 seconds of offline typing merges correctly on reconnect", async ({ browser }) => {
  test.setTimeout(180_000);
  const ana = await signIn(browser, "ana");
  const omar = await signIn(browser, "omar");
  const projectId = await sharedProject(ana, [{ person: omar, role: "EDITOR" }]);
  await Promise.all([openProject(ana, projectId), openProject(omar, projectId)]);

  await omar.context.setOffline(true);
  // Offline emulation stops new connections; close the open socket the way a dropped
  // network would, so the provider notices now rather than at its 30 s timeout.
  await omar.page.evaluate(() => {
    const c = window.__paircode as unknown as {
      conn: { allConnections(): Array<{ provider: { ws: WebSocket | null } }> };
    };
    for (const conn of c.conn.allConnections()) conn.provider.ws?.close();
  });
  await expect(omar.page.getByTestId("status")).not.toHaveText("connected");

  await caretAt(ana.page, 1);
  await caretAt(omar.page, 2);
  const anaWords: string[] = [];
  const omarWords: string[] = [];
  const started = Date.now();
  for (let i = 0; Date.now() - started < 20_000; i++) {
    anaWords.push(`a${i};`);
    omarWords.push(`o${i};`);
    await ana.page.keyboard.type(`a${i};`);
    await omar.page.keyboard.type(`o${i};`);
    await omar.page.waitForTimeout(400);
  }
  // While offline, Omar's edits did not reach Ana (proves the drop was real).
  expect(await editorText(ana.page)).not.toContain(omarWords[0]);

  await omar.context.setOffline(false);
  await expect(omar.page.getByTestId("status")).toHaveText("connected", { timeout: 30_000 });

  await expect
    .poll(async () => (await editorText(ana.page)) === (await editorText(omar.page)), {
      timeout: 15_000,
    })
    .toBe(true);
  const final = await editorText(ana.page);
  expect(final).toContain(anaWords.join(""));
  expect(final).toContain(omarWords.join(""));
  await closeAll(ana, omar);
});
