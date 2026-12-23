import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { chooseMask, createPlayTable, readPlayState } from "./play-helpers";
import { serveTwoVersions } from "./two-versions";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));

test("production app, saved sessions and cached worker analysis reopen fully offline", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload(); // Ensure this page and its new worker are controlled by the installed SW.
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.getByRole("link", { name: "Wallets", exact: true }).click();
  await page.getByRole("button", { name: "Set up a wallet", exact: true }).click();
  await page.getByRole("textbox", { name: "Wallet name", exact: true }).fill("Offline practice");
  await page.getByRole("textbox", { name: "Starting balance", exact: true }).fill("50");
  await page.getByRole("button", { name: "Create wallet", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "Machines", exact: true }).click();
  await page.getByRole("button", { name: /New machine|Create.*machine/i }).first().click();
  await page.getByRole("button", { name: /^Build your own/ }).click();
  await page.getByRole("textbox", { name: "Machine name", exact: true }).fill("Offline Jacks");
  await page.getByRole("button", { name: "Add machine", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByText("Optional table analysis", { exact: true }).click();
  await expect(page.getByText("99.544%", { exact: true })).toBeVisible({ timeout: 45_000 });
  // Opening the table keeps its full analysis file for offline statistics, without loading it.
  await expect.poll(() => page.evaluate(async () => (await (await caches.open("perfect-draw-analyses-v4")).keys()).length), { timeout: 30_000 }).toBe(1);
  await context.setOffline(true);
  // Every built-in table's strategy charts are here from the start, opened or not, for the rule after a miss.
  expect(await page.evaluate(async () => {
    const files = (await Promise.all((await caches.keys()).map(async name => (await caches.open(name)).keys()))).flat().map(request => new URL(request.url).pathname);
    return Promise.all(files.filter(path => path.endsWith(".charts.json")).map(async path => (await (await fetch(path)).json() as unknown[]).length));
  })).toEqual(Array.from({ length: 8 }, () => 3));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Offline Jacks", exact: true })).toBeVisible();
  await page.getByText("Optional table analysis", { exact: true }).click();
  await expect(page.getByText("99.544%", { exact: true })).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: "Silent report", exact: true }).click();
  await expect(page.getByRole("button", { name: "Silent report", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  const pending = (await readPlayState(page)).sessions[0];
  await page.reload();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  expect((await readPlayState(page)).sessions[0].state).toEqual(pending.state);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  const played = await readPlayState(page);
  expect(played.decisions).toHaveLength(1);
  const walletCents = 5000 - 125 + Math.round(played.sessions[0].state.outcome!.totalPayoutCoins * 25);
  expect(played.wallets[0].balanceCents).toBe(walletCents);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  // A click starts an async IndexedDB transaction; wait for its saved-state acknowledgment.
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Wallets", exact: true }).click();
  await expect(page.getByRole("button", { name: "Select wallet Offline practice" })).toContainText(new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(walletCents / 100));
  await page.getByRole("link", { name: "Statistics", exact: true }).click();
  await expect(page.locator(".stats-metric").filter({ hasText: "Primary decisions" }).locator("strong")).toHaveText("1");
  await page.getByRole("button", { name: "Train this", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Check answer", exact: true })).toBeEnabled();
  const focused = (await readPlayState(page)).sessions.find(row => row.trainingFocus)!;
  expect(focused.trainingFocus?.label).toBeTruthy();
  await page.reload();
  await expect(page.getByRole("button", { name: "Check answer", exact: true })).toBeEnabled();
  expect((await readPlayState(page)).sessions.find(row => row.id === focused.id)!.trainingFocus).toEqual(focused.trainingFocus);
  expect(errors).toEqual([]);
});

test("the open-source notices, license texts and source archives ship with the production site and open as files", async ({ page, request }) => {
  await page.goto("/");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.goto("/#/settings");
  const panel = page.getByRole("region", { name: "Open-source licenses" });
  await expect(panel).toContainText("heic-to with libheif and libde265");
  // Each link resolves to the shipped file, even with the service worker in control (never the app shell).
  for (const [name, text] of [["Third-party notices", "libheif 1.23.7"], ["LGPL-3.0", "GNU LESSER GENERAL PUBLIC LICENSE"], ["GPL-3.0", "GNU GENERAL PUBLIC LICENSE"], ["checksums", "libde265-1.0.16.tar.gz"]] as const) {
    const opened = page.waitForEvent("popup");
    await panel.getByRole("link", { name, exact: true }).click();
    const tab = await opened;
    await expect(tab.locator("body")).toContainText(text);
    await expect(tab.locator("#root")).toHaveCount(0);
    await tab.close();
  }
  for (const name of ["heic-to 1.6.7", "libheif 1.23.7", "libde265 1.0.16"]) {
    const href = await panel.getByRole("link", { name, exact: true }).getAttribute("href");
    const response = await request.get(`/${href}`);
    expect(response.status()).toBe(200);
    expect((await response.body()).length).toBeGreaterThan(500_000);
  }
});

/** The running version ("V2" after the deploy in serveTwoVersions), from the footer's build stamp. */
const version = (page: Page) => page.locator(".app-version").innerText().then(text => text.startsWith("BUILD V2") ? 2 : 1);
const update = (page: Page) => page.getByRole("status").getByRole("button", { name: "Update now", exact: true });
/** Marks this page's run, so a reload shows. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { sameRun?: boolean }).sameRun = true; });
const sameRun = (page: Page) => page.evaluate(() => (window as unknown as { sameRun?: boolean }).sameRun === true);
/** What a Home Screen app sees when it's brought back to the front, a while after it last looked for an update. */
async function resume(page: Page) {
  await page.clock.fastForward("02:00");
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
}
async function controlled(page: Page) {
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 30_000 }).toBe(true);
}
/** Whether a page can still load one of its own files. */
const loads = (page: Page, asset: string) => page.evaluate(path => import(path).then(() => true, () => false), asset);

test("a new version waits for Update now: the old one keeps all its files, and a paid hand survives the update", async ({ page, context }) => {
  const site = await serveTwoVersions(DIST);
  try {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.clock.install();
    await page.goto(`${site.url}/`);
    await controlled(page);
    await page.goto(`${site.url}/#/settings`);
    const claude = page.getByRole("group", { name: "Anthropic (Claude)" });
    await claude.getByRole("textbox", { name: "Anthropic (Claude) API key" }).fill("sk-ant-test-key");
    await claude.getByRole("button", { name: "Add key" }).click();
    await page.evaluate(() => { location.hash = "#/"; });
    await createPlayTable(page, { keepPage: true });
    await page.getByRole("button", { name: "Table settings", exact: true }).click();
    await page.getByRole("button", { name: "Silent report", exact: true }).click(); // no review between Draw and the result
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Deal hand", exact: true }).click();
    await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
    await chooseMask(page, 0b00101);
    await mark(page);
    const paid = await readPlayState(page);

    // The deploy is found when the app comes back to the front. Nothing reloads, and every file this version needs is still here.
    site.deploy();
    await resume(page);
    await expect(update(page)).toBeVisible({ timeout: 30_000 });
    expect(await version(page)).toBe(1);
    expect(await loads(page, site.asset("strategy-pdf"))).toBe(true);
    expect(await loads(page, site.asset("engine.worker"))).toBe(true);

    // The AI code isn't kept offline, so the old version can't load it any more: it says what to do.
    await page.evaluate(() => { location.hash = "#/settings"; });
    await claude.getByRole("button", { name: "Test connection" }).click();
    await expect(claude.getByRole("alert")).toHaveText("This AI feature needs the new version of Perfect Draw. Press Update now at the top of the screen, then try again. You'll need to enter your API key again, because it isn't remembered on this device.");
    expect(site.missing).toContain(site.asset("anthropic"));
    expect(await sameRun(page)).toBe(true);

    // Update now, mid-hand: the new version opens on the same screen, with the paid hand exactly as it was.
    await page.evaluate(() => { location.hash = "#/session"; });
    await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
    await update(page).click();
    await expect.poll(() => version(page), { timeout: 30_000 }).toBe(2);
    expect(await sameRun(page)).toBe(false);
    await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
    expect(await readPlayState(page)).toEqual(paid);
    await expect(update(page)).toHaveCount(0);
    await mark(page);
    await page.getByRole("button", { name: "Draw", exact: true }).click();
    await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
    const played = await readPlayState(page);
    expect(played.decisions).toHaveLength(1);
    expect(played.wallets[0].balanceCents).toBe(paid.wallets[0].balanceCents + Math.round(played.sessions[0].state.outcome!.totalPayoutCoins * 25));

    // One reload, not a loop; and the new version is complete offline.
    await resume(page);
    expect(await sameRun(page)).toBe(true);
    await expect(update(page)).toHaveCount(0);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
    expect(await version(page)).toBe(2);
    expect(errors).toEqual([]);
  } finally { await site.close(); }
});

test("a new version left alone starts at the next full launch, and updating one tab never reloads another", async ({ page, context }) => {
  const site = await serveTwoVersions(DIST);
  try {
    await page.goto(`${site.url}/`);
    await controlled(page);
    const second = await context.newPage();
    await second.goto(`${site.url}/#/heuristics`);
    await expect(second.locator(".app-version")).toBeVisible();
    await mark(second);

    // Reopening one tab finds the update for both.
    site.deploy();
    await page.reload();
    await expect(update(page)).toBeVisible({ timeout: 30_000 });
    await expect(update(second)).toBeVisible();
    expect([await version(page), await version(second)]).toEqual([1, 1]);

    // Updating the first leaves the second running. Its files are gone now, so it still offers the update, and its own tap applies it.
    await update(page).click();
    await expect.poll(() => version(page), { timeout: 30_000 }).toBe(2);
    expect(await version(second)).toBe(1);
    expect(await sameRun(second)).toBe(true);
    expect(await loads(second, site.asset("strategy-pdf"))).toBe(false);
    await update(second).click();
    await expect.poll(() => version(second), { timeout: 30_000 }).toBe(2);
    await expect(update(second)).toHaveCount(0);
  } finally { await site.close(); }

  // Nobody taps: closing the app and opening it again is enough.
  const next = await serveTwoVersions(DIST);
  try {
    await page.goto(`${next.url}/`);
    await controlled(page);
    next.deploy();
    await page.reload();
    await expect(page.getByRole("button", { name: "Update now", exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await version(page)).toBe(1);
    for (const tab of context.pages()) await tab.close();
    const reopened = await context.newPage();
    await reopened.goto(`${next.url}/`);
    expect(await version(reopened)).toBe(2);
    await expect(reopened.getByRole("button", { name: "Update now", exact: true })).toHaveCount(0);
  } finally { await next.close(); }
});

test("a hard-reloaded page, which runs past the service worker, is offered the update too", async ({ page, context }) => {
  const site = await serveTwoVersions(DIST);
  try {
    await page.goto(`${site.url}/`);
    await controlled(page);
    await expect(update(page)).toHaveCount(0); // a first visit has nothing to update
    const reloaded = page.waitForEvent("load");
    await (await context.newCDPSession(page)).send("Page.reload", { ignoreCache: true });
    await reloaded;
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(false);
    site.deploy();
    await (await context.newPage()).goto(`${site.url}/`); // another tab finds the new version
    await expect(update(page)).toBeVisible({ timeout: 30_000 });
    expect(await version(page)).toBe(1);
    await update(page).click();
    await expect.poll(() => version(page), { timeout: 30_000 }).toBe(2);
    await expect(update(page)).toHaveCount(0);
  } finally { await site.close(); }
});
