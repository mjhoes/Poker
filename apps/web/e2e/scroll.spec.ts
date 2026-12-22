import { devices, expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { createPlayTable } from "./play-helpers";

/* Where a page opens, at an iPhone's size: a new page at its top, Back and Forward where the player left it. */
const { defaultBrowserType: _engine, ...iPhone } = devices["iPhone 13"];
test.use(iPhone);

const link = (page: Page, name: string) => page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));
/** Scrolls as a player would leave it, once the page is tall enough (the first statistics are slow on the dev server). */
async function scrollTo(page: Page, y: number) {
  await expect.poll(() => page.evaluate(top => { window.scrollTo({ top, behavior: "instant" }); return Math.round(window.scrollY); }, y), { timeout: 60_000 }).toBe(y);
}
/** Two painted frames: anything that would still move the page has had its chance. */
const painted = (page: Page) => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
async function expectAt(page: Page, y: number) {
  await expect.poll(() => scrollY(page), { timeout: 30_000 }).toBe(y);
  await painted(page);
  expect(await scrollY(page)).toBe(y);
}
async function expectTop(page: Page, title: string) {
  await expect(heading(page, title)).toBeInViewport();
  await expectAt(page, 0);
}
/** Makes Statistics and Cruise wait for their data until `release`, as on a slow phone. */
async function holdData(page: Page) {
  await page.evaluate(async () => {
    const statsPath = "/src/services/statistics.ts", cruisePath = "/src/services/cruise.ts";
    const [{ statsService }, { tripService }] = await Promise.all([import(statsPath), import(cruisePath)]);
    const report = statsService.report, list = tripService.list;
    let open = () => {};
    const gate = new Promise<void>(resolve => { open = resolve; });
    statsService.report = async (input: unknown) => { await gate; return report(input); };
    // Outside Dexie's own promises, which can't wait for anything else inside a live query.
    tripService.list = () => new Promise((resolve, reject) => { void gate.then(() => list()).then(resolve, reject); });
    Object.assign(window, { releaseData: () => { open(); statsService.report = report; tripService.list = list; } });
  });
  return { release: () => page.evaluate(() => (window as unknown as { releaseData: () => void }).releaseData()) };
}

test("a new page opens at its top; Back and Forward return to the place left, also when the data comes late", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page, { mode: "drill" });
  const loading = page.getByLabel("Loading statistics");

  await link(page, "Cruise").click();
  await expect(page.getByRole("button", { name: "Plan a trip" })).toBeVisible();
  await scrollTo(page, 400);
  await link(page, "Statistics").click();
  await expectTop(page, "Decision ledger");
  await scrollTo(page, 1500);
  await link(page, "Train").click();
  await expectTop(page, "Practice what costs you most.");
  await scrollTo(page, 300);

  // The page is too short for its old place until the data is in, then goes there by itself.
  let data = await holdData(page);
  await page.goBack();
  await expect(loading).toBeVisible();
  expect(await scrollY(page)).toBeLessThan(1500);
  await data.release();
  await expectAt(page, 1500);
  data = await holdData(page);
  await page.goBack();
  await expect(page.locator(".main-content > .skeleton")).toBeVisible();
  await data.release();
  await expectAt(page, 400);
  await page.goForward();
  await expectAt(page, 1500);
  await page.goForward();
  await expectAt(page, 300);

  // Once the player has scrolled, late data never pulls the page back.
  data = await holdData(page);
  await page.goBack();
  await expect(loading).toBeVisible();
  await painted(page);
  const waiting = await scrollY(page);
  expect(waiting).toBeGreaterThan(60);
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, -60);
  await expect.poll(() => scrollY(page)).toBeLessThan(waiting);
  await data.release();
  await expect(loading).toHaveCount(0);
  await painted(page);
  expect(await scrollY(page)).toBeLessThan(waiting);

  // Nor after a scroll with no touch, wheel or key (VoiceOver, a tap on the status bar), on a phone that was turned.
  await scrollTo(page, 1500);
  await link(page, "Train").click();
  await expectTop(page, "Practice what costs you most.");
  await page.goBack();
  await expectAt(page, 1500);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: size.height - 90 });
  await painted(page);
  await scrollTo(page, 0);
  await painted(page);
  await page.evaluate(() => { document.body.append(Object.assign(document.createElement("div"), { id: "late", style: "height: 80px" })); });
  await painted(page);
  expect(await scrollY(page)).toBe(0);
  await page.evaluate(() => { document.getElementById("late")!.remove(); });
  await page.setViewportSize(size);

  // The link of the page already open goes to its top, and Back still knows the page before it.
  await scrollTo(page, 1500);
  await link(page, "Statistics").click();
  await expectAt(page, 0);
  await page.goBack();
  await expectAt(page, 400);

  // Back still knows the place after a reload of the page that followed.
  await link(page, "Wallets").click();
  await expectTop(page, "Your bankroll, clearly kept.");
  await page.reload();
  await expect(heading(page, "Your bankroll, clearly kept.")).toBeVisible();
  await page.goBack();
  await expectAt(page, 400);
  expect(errors).toEqual([]);
});

test("a section link still opens its section; a change of search alone doesn't move the page", async ({ page }) => {
  test.setTimeout(150_000);
  await createPlayTable(page, { mode: "drill" });
  await link(page, "Statistics").click();
  const addKey = page.getByRole("link", { name: "Add an AI key to get a coach report" });
  await expect(addKey).toBeVisible({ timeout: 60_000 });
  // After a reload the browser restores the page's place; the first link tapped then must open its section all the same.
  await page.reload();
  await expect(addKey).toBeVisible({ timeout: 60_000 });
  // The place at the tap itself: Playwright scrolls to the link first.
  await addKey.evaluate(element => element.addEventListener("click", () => { Object.assign(window, { leftAt: Math.round(window.scrollY) }); }));
  await addKey.click();
  const left = await page.evaluate(() => (window as unknown as { leftAt: number }).leftAt);
  expect(left).toBeGreaterThan(300);
  await expect(page.getByRole("heading", { name: "AI explanations" })).toBeVisible();
  // The section's title ends up just below the sticky header, not behind it.
  const belowHeader = () => page.evaluate(() => document.getElementById("ai-heading")!.getBoundingClientRect().top - document.querySelector(".app-header")!.getBoundingClientRect().bottom);
  await expect.poll(async () => { const before = await belowHeader(); await painted(page); return before === await belowHeader() ? before : Infinity; }).toBeLessThan(120);
  expect(await belowHeader()).toBeGreaterThan(0);
  // Back to the section's page returns to where it was left, not to the section. Nor does a reload go to the section again.
  await scrollTo(page, 200);
  await page.reload();
  await expect(page.getByRole("heading", { name: "AI explanations" })).toBeAttached();
  await page.waitForTimeout(500); // the time a smooth scroll to it would take
  expect(await scrollY(page)).toBeLessThanOrEqual(200);
  await scrollTo(page, 200);
  await link(page, "Analyze").click();
  await expectTop(page, "Analyze a hand");
  await page.goBack();
  await expectAt(page, 200);
  await page.goBack();
  await expectAt(page, left);

  await link(page, "Analyze").click();
  await page.getByRole("textbox", { name: "Type a hand" }).fill("As Ac 8d 8h 3c");
  await expect(page).toHaveURL(/hand=AsAc8d8h3c&/);
  const results = page.getByRole("region", { name: "Holds ranked" });
  await expect(results).toBeVisible();
  await scrollTo(page, 250);
  await page.getByRole("radio", { name: "1 coin", exact: true }).evaluate(chip => (chip as HTMLElement).click()); // no scrolling into view
  await expect(page).toHaveURL(/bet=1$/);
  await expect(results).toBeVisible();
  await expectAt(page, 250);
  await page.evaluate(() => { window.location.hash = window.location.hash.replace("AsAc8d8h3c", "KsKd5c5h9s"); });
  await expect(page.getByRole("textbox", { name: "Type a hand" })).toHaveValue("Ks Kd 5c 5h 9s");
  await expect(results).toBeVisible();
  await expectAt(page, 250);
});

test("a session's report opens at its top, and playing a hand doesn't scroll", async ({ page }) => {
  test.setTimeout(120_000);
  await createPlayTable(page, { mode: "drill" });
  await scrollTo(page, 120);
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  const check = page.getByRole("button", { name: "Check answer", exact: true });
  await expect(check).toBeEnabled();
  await expectAt(page, 120);

  // Leaving mid-hand and coming back returns to the table where it was.
  await link(page, "Wallets").click();
  await expectTop(page, "Your bankroll, clearly kept.");
  await page.goBack();
  await expect(check).toBeEnabled();
  await expectAt(page, 120);
  await check.click();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeEnabled();
  await expectAt(page, 120);

  const report = page.getByRole("region", { name: "Session report" }), view = page.getByRole("button", { name: "View report" });
  await page.getByRole("button", { name: "Close session" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session" }).click();
  await expect(report).toBeVisible();
  await expectAt(page, 0);
  // Its own row in the history below leads back up to it.
  await view.scrollIntoViewIfNeeded();
  expect(await scrollY(page)).toBeGreaterThan(100);
  await view.click();
  await expectAt(page, 0);
  await page.reload();
  await expect(heading(page, "No table open")).toBeVisible();
  await scrollTo(page, 150);
  await view.click();
  await expect(report).toBeVisible();
  await expectAt(page, 0);
});
