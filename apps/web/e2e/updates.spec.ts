import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { chooseMask, createPlayTable, readPlayState } from "./play-helpers";

/*
 * "Update now" on screen. The dev server has no service worker, so a stand-in reports the new version; pwa.spec.ts
 * updates between two real builds.
 */
async function startStandIn(page: Page) {
  await page.evaluate(async () => {
    const container = Object.assign(new EventTarget(), {
      controller: {}, registration: Object.assign(new EventTarget(), { active: {}, waiting: null as unknown, installing: null as unknown, update: async () => {} }),
      register: async () => container.registration,
    });
    (window as unknown as { standIn: typeof container }).standIn = container;
    const { startUpdates } = await import(/* @vite-ignore */ "/src/updates.ts" as string);
    startUpdates(container);
  });
}
type StandIn = { standIn: EventTarget & { controller: unknown; registration: EventTarget & { waiting: unknown; installing: unknown } } };
/** A new version has been downloaded and waits. Tapping "Update now" makes it take over, as the real one does. */
const versionArrives = (page: Page) => page.evaluate(() => {
  const { standIn } = window as unknown as StandIn;
  const next = Object.assign(new EventTarget(), { state: "installing", postMessage: (message: { type: string }) => { if (message.type === "SKIP_WAITING") { standIn.controller = next; standIn.dispatchEvent(new Event("controllerchange")); } } });
  standIn.registration.installing = next; standIn.registration.dispatchEvent(new Event("updatefound"));
  standIn.registration.installing = null; standIn.registration.waiting = next;
  next.state = "installed"; next.dispatchEvent(new Event("statechange"));
});
const updateButton = (page: Page) => page.getByRole("status").getByRole("button", { name: "Update now", exact: true });

test("Update now fits every width without moving the hand being played, and the hand survives the update", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page);
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  await chooseMask(page, 0b00110);
  const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
  const places = async () => ({ header: await box(".app-header"), nav: await box(".nav-links"), heading: await box("main h1"), draw: await page.getByRole("button", { name: "Draw", exact: true }).boundingBox() });
  for (const width of [1440, 1280, 1180, 1024, 844, 768, 390, 375, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.reload();
    await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
    await page.evaluate(() => document.fonts.ready);
    await startStandIn(page);
    const before = await places();
    await versionArrives(page);
    await expect(updateButton(page)).toBeVisible();
    const after = await places();
    expect({ width, ...after, nav: { ...after.nav, x: 0, width: 0 } }).toEqual({ width, ...before, nav: { ...before.nav, x: 0, width: 0 } }); // nothing under a finger moves
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} px wide`).toBe(true);
    // Whole and tappable: inside the header, clear of the brand and the bankroll.
    const button = (await updateButton(page).boundingBox())!, brand = await box(".brand"), chip = await box(".bankroll-chip");
    expect(button.x, `${width} px wide`).toBeGreaterThanOrEqual(brand.x + brand.width);
    expect(button.x + button.width, `${width} px wide`).toBeLessThanOrEqual(chip.x);
    expect(chip.x + chip.width).toBeLessThanOrEqual(width);
    await expect(page.getByRole("link", { name: "Perfect Draw home" })).toBeVisible();
    // The links make room for the button by scrolling, with the current page's link still in view.
    await expect.poll(async () => { const nav = await box(".nav-links"), link = await box(".nav-link.active"); return link.x >= nav.x - 1 && link.x + link.width <= nav.x + nav.width + 1; }, { message: `${width} px wide` }).toBe(true);
  }
  const paid = await readPlayState(page);
  await updateButton(page).click();
  await expect(updateButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  expect(await readPlayState(page)).toEqual(paid);
  expect(errors).toEqual([]);
});

test("Update now shares the smallest screen's header with a seven-figure bankroll", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await createPlayTable(page, { amount: "9999999.99" });
  await page.evaluate(() => document.fonts.ready);
  await startStandIn(page);
  const header = await page.locator(".app-header").boundingBox();
  await versionArrives(page);
  await expect(updateButton(page)).toBeVisible();
  expect(await page.locator(".app-header").boundingBox()).toEqual(header);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("a new version arriving during a dialog leaves it alone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/wallets");
  await page.getByRole("button", { name: "Set up a wallet", exact: true }).click();
  const name = page.getByRole("textbox", { name: "Wallet name", exact: true });
  await name.fill("Cruise money");
  await startStandIn(page);
  await versionArrives(page);
  await expect(page.locator(".update-now")).toBeAttached();
  await expect(name).toHaveValue("Cruise money");
  await expect(name).toBeFocused();
  await expect(updateButton(page).click({ timeout: 1_000, trial: true })).rejects.toThrow(); // under the dialog until it closes
  await page.getByRole("button", { name: "Create wallet", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Select wallet Cruise money" })).toBeVisible();
  await updateButton(page).click({ trial: true });
});

test("code an update removed says to update, not that a file is missing", async ({ page }) => {
  await createPlayTable(page, { mode: "drill" });
  await page.route(/\/src\/print\/strategy-pdf\.ts/, route => route.fulfill({ status: 404, body: "Not found" }));
  await page.goto("/#/heuristics");
  const print = page.getByRole("region", { name: "Take your strategy with you" });
  const make = async () => { await print.getByRole("radiogroup", { name: "Chart" }).getByRole("radio", { name: "Beginner" }).click(); await print.getByRole("button", { name: "Download PDF" }).click(); };
  await startStandIn(page);
  await make();
  await expect(print.getByRole("alert")).toHaveText("Couldn't make the PDF: The PDF maker couldn't be loaded. Check your connection and try again.", { timeout: 60_000 });
  await versionArrives(page);
  await make();
  await expect(print.getByRole("alert")).toHaveText("Couldn't make the PDF: The PDF maker needs the new version of Perfect Draw. Press Update now at the top of the screen, then try again.", { timeout: 60_000 });

  // The engine too, in a tab left open while another one updated.
  await page.goto("/");
  await page.reload();
  await page.route(/engine\.worker\.ts/, route => route.fulfill({ status: 404, body: "Not found" }));
  await startStandIn(page);
  await page.evaluate(() => { const { standIn } = window as unknown as StandIn; standIn.controller = {}; standIn.dispatchEvent(new Event("controllerchange")); });
  await expect(updateButton(page)).toBeVisible();
  await page.evaluate(() => { location.hash = "#/analyze?hand=AsAc8d8h3c"; });
  await expect(page.getByRole("alert").filter({ hasText: "The local engine" }).first()).toContainText("The local engine needs the new version of Perfect Draw. Press Update now at the top of the screen, then try again. Your saved hand has not changed.");
});
