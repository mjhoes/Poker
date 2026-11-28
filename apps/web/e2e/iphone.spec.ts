import { devices, expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { createPlayTable } from "./play-helpers";

/*
 * Perfect Draw on an iPhone's Home Screen (docs/20-IPHONE-PLAN.md), with an iPhone's size, touch and user agent (the
 * engine here is Chromium: Safari itself isn't available to these tests). The share sheet is stubbed to record what it
 * was handed.
 */
const { defaultBrowserType: _engine, ...iPhone } = devices["iPhone 13"];
test.use(iPhone);

async function recordShares(page: Page, options: { standalone?: boolean } = {}) {
  await page.addInitScript(({ standalone }) => {
    const shared: { name: string; type: string; size: number }[] = [];
    (window as unknown as { shared: typeof shared }).shared = shared;
    Object.defineProperty(navigator, "canShare", { configurable: true, value: (data: { files?: File[] }) => !!data.files?.length });
    Object.defineProperty(navigator, "share", { configurable: true, value: async (data: { files: File[] }) => { for (const file of data.files) shared.push({ name: file.name, type: file.type, size: file.size }); } });
    if (standalone) {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => query === "(display-mode: standalone)" ? { ...original(query), matches: true, media: query } as MediaQueryList : original(query);
    }
  }, options);
}
const shares = (page: Page) => page.evaluate(() => (window as unknown as { shared: { name: string; type: string; size: number }[] }).shared);

test("on an iPhone: Home Screen tags, install steps, and saving through the share sheet", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await recordShares(page);
  await createPlayTable(page, { mode: "drill" });

  // Opens full screen from the Home Screen, under its own name, clear of the notch and home indicator.
  const meta = (name: string) => page.locator(`meta[name="${name}"]`).getAttribute("content");
  expect(await meta("viewport")).toContain("viewport-fit=cover");
  expect(await meta("apple-mobile-web-app-capable")).toBe("yes");
  expect(await meta("apple-mobile-web-app-title")).toBe("Perfect Draw");
  expect(await meta("apple-mobile-web-app-status-bar-style")).toBe("default");
  const rules = await page.evaluate(() => [...document.styleSheets].flatMap(sheet => { try { return [...sheet.cssRules].map(rule => rule.cssText); } catch { return []; } }).join("\n"));
  expect(rules).toMatch(/@supports \(-webkit-touch-callout: none\)[\s\S]*font-size: max\(16px, 1em\) !important/); // no zoom on fields
  expect(rules).toContain("env(safe-area-inset-bottom)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

  // Settings: the iPhone's steps to add it to the Home Screen.
  await page.goto("/#/settings");
  const install = page.getByRole("region", { name: "Use it like an app" });
  await expect(install).toContainText("On this iPhone: open this page in Safari, tap Share, then Add to Home Screen.");
  await expect(install).not.toContainText("Android");

  // A backup goes to the share sheet from its toast (the sheet needs a tap of its own).
  await page.getByRole("button", { name: "Export backup" }).click();
  const toast = page.getByRole("status").filter({ hasText: "Your backup is ready." });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Save or share" }).click();
  await expect.poll(() => shares(page)).toEqual([expect.objectContaining({ name: expect.stringMatching(/^perfect-draw-backup-\d{4}-\d{2}-\d{2}\.json$/), type: "application/json" })]);

  // The strategy PDF too: made first, then shared.
  await page.getByRole("link", { name: "Heuristics", exact: true }).click();
  const print = page.getByRole("region", { name: "Take your strategy with you" });
  await print.getByRole("radiogroup", { name: "Chart" }).getByRole("radio", { name: "Beginner" }).click();
  await print.getByRole("button", { name: "Make PDF" }).click();
  await expect(print.getByRole("status").filter({ hasText: /^Your PDF is ready: 1 page and a wallet card of \d panels\.$/ })).toBeVisible({ timeout: 60_000 });
  await print.getByRole("button", { name: "Save or share the PDF" }).click();
  await expect.poll(async () => (await shares(page)).at(-1)).toEqual(expect.objectContaining({ name: expect.stringMatching(/-beginner\.pdf$/), type: "application/pdf" }));
  expect((await shares(page)).at(-1)!.size).toBeGreaterThan(5_000);
  await expect(print.getByRole("button", { name: "Save or share the PDF" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("opened from the Home Screen, Settings says so", async ({ page }) => {
  await recordShares(page, { standalone: true });
  await page.goto("/#/settings");
  await expect(page.getByRole("region", { name: "You're using the app from your Home Screen." })).toContainText("Each phone keeps its own data.");
});
