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
    // Each share takes the next outcome queued in `shareOutcomes` (the person closing the sheet, or a failure), else succeeds.
    const shared: { name: string; type: string; size: number }[] = [], outcomes: ("cancel" | "fail")[] = [];
    Object.assign(window, { shared, shareOutcomes: outcomes, shareCalls: 0 });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: (data: { files?: File[] }) => !!data.files?.length });
    Object.defineProperty(navigator, "share", { configurable: true, value: async (data: { files: File[] }) => {
      (window as unknown as { shareCalls: number }).shareCalls++;
      const outcome = outcomes.shift();
      if (outcome === "cancel") throw new DOMException("Share canceled", "AbortError");
      if (outcome === "fail") throw new DOMException("The share sheet couldn't open", "NotAllowedError");
      for (const file of data.files) shared.push({ name: file.name, type: file.type, size: file.size });
    } });
    if (standalone) {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => query === "(display-mode: standalone)" ? { ...original(query), matches: true, media: query } as MediaQueryList : original(query);
    }
  }, options);
}
const shares = (page: Page) => page.evaluate(() => (window as unknown as { shared: { name: string; type: string; size: number }[] }).shared);
const shareCalls = (page: Page) => page.evaluate(() => (window as unknown as { shareCalls: number }).shareCalls);
const nextShares = (page: Page, outcomes: ("cancel" | "fail")[]) => page.evaluate(list => { (window as unknown as { shareOutcomes: string[] }).shareOutcomes.push(...list); }, outcomes);
const signals = (page: Page, name: string) => page.evaluate(mark => (window as unknown as { __perfectDrawSignals?: Record<string, number> }).__perfectDrawSignals?.[mark] ?? 0, name);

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

  // A backup goes to the share sheet from its toast (the sheet needs a tap of its own). It counts as exported only once
  // it has been handed off: closing the sheet or a failed share leaves the toast to try again and records nothing.
  const lastExport = page.locator(".metric-row").filter({ hasText: "Last successful export" }).locator("strong");
  await page.getByRole("button", { name: "Export backup" }).click();
  const toast = page.getByRole("status").filter({ hasText: "Your backup is ready." });
  const saveBackup = toast.getByRole("button", { name: "Save or share" });
  await expect(toast).toBeVisible();
  await expect(lastExport).toHaveText("Not yet");
  await nextShares(page, ["cancel", "fail"]);
  await saveBackup.click();
  await expect.poll(() => shareCalls(page)).toBe(1);
  await expect(saveBackup).toBeEnabled();
  await saveBackup.click();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't share the backup: The share sheet couldn't open" })).toBeVisible();
  expect(await shareCalls(page)).toBe(2);
  await expect(saveBackup).toBeEnabled();
  await expect(lastExport).toHaveText("Not yet");
  expect(await shares(page)).toEqual([]);
  await saveBackup.click();
  await expect.poll(() => shares(page)).toEqual([expect.objectContaining({ name: expect.stringMatching(/^perfect-draw-backup-\d{4}-\d{2}-\d{2}\.json$/), type: "application/json" })]);
  await expect(toast).toHaveCount(0);
  await expect(lastExport).not.toHaveText("Not yet");

  // The strategy PDF too: made first, then shared.
  await page.getByRole("link", { name: "Heuristics", exact: true }).click();
  const print = page.getByRole("region", { name: "Take your strategy with you" });
  await print.getByRole("radiogroup", { name: "Chart" }).getByRole("radio", { name: "Beginner" }).click();
  await print.getByRole("button", { name: "Make PDF" }).click();
  const readyNote = print.getByRole("status").filter({ hasText: /^Your PDF is ready: 1 page and a wallet card of \d panels\.$/ });
  const sharePdf = print.getByRole("button", { name: "Save or share the PDF" });
  await expect(readyNote).toBeVisible({ timeout: 60_000 });
  // A PDF made for one chart is never shared for another: changing the chart (even back) drops it.
  await print.getByRole("radiogroup", { name: "Chart" }).getByRole("radio", { name: "Expert" }).click();
  await expect(sharePdf).toHaveCount(0);
  await expect(readyNote).toHaveCount(0);
  await print.getByRole("radiogroup", { name: "Chart" }).getByRole("radio", { name: "Beginner" }).click();
  await expect(sharePdf).toHaveCount(0);
  await print.getByRole("button", { name: "Make PDF" }).click();
  await expect(readyNote).toBeVisible({ timeout: 60_000 });
  await sharePdf.click();
  await expect.poll(async () => (await shares(page)).at(-1)).toEqual(expect.objectContaining({ name: expect.stringMatching(/-beginner\.pdf$/), type: "application/pdf" }));
  expect((await shares(page)).at(-1)!.size).toBeGreaterThan(5_000);
  await expect(print.getByRole("button", { name: "Save or share the PDF" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a PDF still being made when the paper changes is dropped, not offered", async ({ page }) => {
  test.setTimeout(150_000);
  await recordShares(page);
  await createPlayTable(page, { mode: "drill" });
  // Hold the PDF module so the build is certain to be running when the paper changes.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/print\/strategy-pdf\.ts/, async route => { await held; await route.continue(); });
  await page.getByRole("link", { name: "Heuristics", exact: true }).click();
  const print = page.getByRole("region", { name: "Take your strategy with you" });
  await print.getByRole("radiogroup", { name: "Chart" }).getByRole("radio", { name: "Beginner" }).click();
  await print.getByRole("combobox", { name: "Paper" }).selectOption("letter");
  const loading = page.waitForRequest(/\/src\/print\/strategy-pdf\.ts/, { timeout: 60_000 });
  await print.getByRole("button", { name: "Make PDF" }).click();
  await loading;
  await print.getByRole("combobox", { name: "Paper" }).selectOption("a4");
  await expect(print.getByRole("button", { name: "Make PDF" })).toBeEnabled();
  release();
  await expect.poll(() => signals(page, "print:build-dropped"), { timeout: 30_000 }).toBe(1);
  await expect(print.getByRole("button", { name: "Save or share the PDF" })).toHaveCount(0);
  await expect(print.getByRole("status")).toHaveCount(0);
  // Made again for A4, it's offered and shared.
  await print.getByRole("button", { name: "Make PDF" }).click();
  await print.getByRole("button", { name: "Save or share the PDF" }).click({ timeout: 60_000 });
  await expect.poll(async () => (await shares(page)).map(file => file.name)).toEqual([expect.stringMatching(/-beginner\.pdf$/)]);
});

test("opened from the Home Screen, Settings says so", async ({ page }) => {
  await recordShares(page, { standalone: true });
  await page.goto("/#/settings");
  await expect(page.getByRole("region", { name: "You're using the app from your Home Screen." })).toContainText("Each phone keeps its own data.");
});

test("on a phone, the session header is one row and says each thing once", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: /^Start with/ }).click();
  await page.getByRole("button", { name: "Add 9/6 Jacks or Better" }).click();
  await page.getByRole("article", { name: "9/6 Jacks or Better · 25¢" }).getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  const header = page.locator(".session-bar");
  for (const width of [390, 375, 320]) {
    await page.setViewportSize({ width, height: 844 });
    // The name already says the pay table and coin, and the only open session is this one: no detail line, no rail.
    await expect(header.getByRole("heading", { level: 1, name: "9/6 Jacks or Better · 25¢" })).toBeVisible();
    await expect(page.locator(".session-bar-meta-short")).toHaveCount(0);
    await expect(page.locator(".session-rail")).toBeHidden();
    // Pause and Close session are icon buttons with their names kept.
    for (const name of ["Pause", "Close session"]) {
      const button = header.getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      expect((await button.boundingBox())!.width).toBeLessThanOrEqual(44);
    }
    expect((await header.boundingBox())!.height, `header height at ${width}px`).toBeLessThanOrEqual(56);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  // Paused, the header says so and offers Resume.
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(header.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await expect(header.getByText("Paused", { exact: true })).toBeVisible();
});

test("on a phone, a custom machine name gets the pay table and coin under it", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await createPlayTable(page);
  await expect(page.getByRole("heading", { level: 1, name: "Play test table" })).toBeVisible();
  await expect(page.locator(".session-bar-meta-short")).toHaveText(/^.+ · 25¢$/);
});
