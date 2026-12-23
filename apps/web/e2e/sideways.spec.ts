import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { createPlayTable } from "./play-helpers";

/*
 * No page slides sideways, at any size a player holds: phones upright and on their side, iPads and desktops. Saved
 * data is what widens pages (tables with rows, long names, open sessions, a big bankroll), so it's all here.
 */
const SIZES = [[320, 693], [375, 812], [390, 844], [844, 390], [932, 430], [768, 1024], [820, 1180], [1024, 768], [1180, 820], [1280, 900], [1440, 900]] as const;
const PAGES = [
  // Each page's text that only shows once its saved data has loaded.
  { route: "/", loaded: "Pick a machine." }, { route: "/wallets", loaded: "Add credits" },
  { route: "/session", loaded: "Deal hand" }, { route: "/analyze", loaded: "Analyze a hand" },
  { route: "/train", loaded: "Next review" }, { route: "/heuristics", loaded: "Rules you can remember." },
  { route: "/stats", loaded: "Primary decisions" }, { route: "/cruise", loaded: "What each session cost" },
  { route: "/settings", loaded: "Your pay tables" },
] as const;

/** As long as a name can be, with nowhere to break it. */
const UNBROKEN = "Casino".repeat(17).slice(0, 100);
/** Through the app's own services: a big bankroll, three open sessions and a closed one, mistakes, a trip with play. */
async function seed(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Practice perfect video poker." })).toBeVisible();
  await page.evaluate(async unbroken => {
    const load = <T>(path: string) => import(path) as Promise<T>;
    const { walletService } = await load<typeof import("../src/services/wallets")>("/src/services/wallets.ts");
    const { machineService } = await load<typeof import("../src/services/machines")>("/src/services/machines.ts");
    const { sessionService } = await load<typeof import("../src/services/sessions")>("/src/services/sessions.ts");
    const { playService } = await load<typeof import("../src/services/play")>("/src/services/play.ts");
    const { starterDraft } = await load<typeof import("../src/machines/machine-info")>("/src/machines/machine-info.ts");
    const { casinoService, programService, rewardService, tripService } = await load<typeof import("../src/services/cruise")>("/src/services/cruise.ts");
    const wallet = await walletService.create({ name: unbroken, initialCents: 1_234_567_89 });
    const machine = (slug: string, name: string) => machineService.save({ ...starterDraft(slug, wallet.id)!, name, casinoName: "Casino Royale, Wonder of the Seas", location: "Deck 4, by the elevators" });
    const drills = await machine("jacks-or-better-9-6", unbroken);
    const deuces = await machine("deuces-wild-full-pay", "Full-pay Deuces Wild on the downtown carousel");
    const play = async (id: string, hands: number) => {
      let handId: string | null = null;
      for (let hand = 0; hand < hands; hand++) {
        handId = (await playService.deal(id, handId)).state.handId!;
        await playService.submit(id, handId); // nothing held: usually a mistake
      }
    };
    const closed = await sessionService.start({ machineId: drills.id, walletId: wallet.id, mode: "drill" });
    await play(closed.id, 8);
    await sessionService.close(closed.id);
    await sessionService.start({ machineId: deuces.id, walletId: wallet.id, mode: "drill" });
    await sessionService.start({ machineId: deuces.id, walletId: wallet.id, mode: "free_play" });
    await sessionService.start({ machineId: drills.id, walletId: wallet.id, mode: "free_play" });

    const [program] = await programService.list();
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA");
    const trip = await tripService.save({ programId: program.id, shipName: unbroken, sailStart: day(-1), sailEnd: day(6), targetPoints: 25_000 });
    const sitting = { tripId: trip.id, paytableId: deuces.paytableId, familyId: "deuces_wild" as const, gameName: "Full-pay Deuces Wild on the downtown carousel", denominationCents: 100, coins: 5, cashInCents: 1_250_000, pointsBefore: 11_200 };
    for (const cashOutCents of [0, 1_875_050]) {
      const session = await casinoService.start(sitting);
      await casinoService.close(session.id, { cashOutCents, pointsAfter: 12_345 });
    }
    await casinoService.start(sitting);
    await rewardService.add({ programId: program.id, tripId: trip.id, description: unbroken, type: "cruise", valueCents: 349_900, receivedAt: Date.now() });
  }, UNBROKEN);
}
async function open(page: Page, { route, loaded }: typeof PAGES[number]) {
  await page.evaluate(to => { location.hash = to; }, route);
  await expect(page.locator("main").getByText(loaded, { exact: true }).or(page.getByRole("button", { name: loaded, exact: true })).first()).toBeVisible({ timeout: 60_000 });
}
/** How wide the page is, and what sticks out if that's more than the screen. */
const width = (page: Page) => page.evaluate(() => {
  const page = document.documentElement.scrollWidth, screen = innerWidth;
  if (page === screen) return null;
  // Clipped by a scrolling box: an absolutely positioned element escapes every box up to its offset parent.
  const clipped = (node: Element | null): boolean => {
    if (!node || node === document.body) return false;
    const box = getComputedStyle(node).position === "absolute" ? (node as HTMLElement).offsetParent : node.parentElement;
    return !!box && box !== document.body && (getComputedStyle(box).overflowX !== "visible" || clipped(box));
  };
  const wide = [...document.querySelectorAll("body *")].filter(node => node.getBoundingClientRect().right > screen + 1 && !clipped(node));
  return `${page} px wide on a ${screen} px screen: ${wide.slice(0, 3).map(node => `${node.tagName.toLowerCase()}.${node.getAttribute("class") ?? ""}`).join(", ")}`;
});

test("no page slides sideways on a phone, a phone on its side, an iPad or a desktop", async ({ page }) => {
  test.setTimeout(150_000);
  await seed(page);
  const sliding: string[] = [];
  for (const entry of PAGES) {
    await open(page, entry);
    await page.locator("main details").evaluateAll(list => list.forEach(node => { (node as HTMLDetailsElement).open = true; }));
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      // Charts redraw after a resize: a page counts as sliding only if it stays too wide.
      let found = await width(page);
      for (let tries = 0; found && tries < 5; tries++) { await page.waitForTimeout(100); found = await width(page); }
      if (found) sliding.push(`${entry.route} at ${w}x${h}: ${found}`);
    }
  }
  expect(sliding).toEqual([]);
});

test("the header keeps one row on a phone on its side, with the current page's link in view and every link in reach", async ({ page }) => {
  await seed(page);
  const nav = page.getByRole("navigation", { name: "Main navigation" }), links = nav.getByRole("link");
  const cutOff = (name: string) => nav.evaluate((box, label) => {
    const link = [...box.querySelectorAll("a")].find(item => item.textContent === label)!.getBoundingClientRect(), room = box.getBoundingClientRect();
    return Math.round(Math.max(0, room.left - link.left, link.right - room.right));
  }, name);
  const names = ["Machines", "Wallets", "Session room", "Analyze", "Train", "Heuristics", "Statistics", "Cruise", "Settings"];
  for (const [w, h] of [[844, 390], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await expect(links).toHaveText(names);
    for (const [index, { route }] of [...PAGES.entries()].reverse()) {
      await page.evaluate(to => { location.hash = to; }, route);
      await expect(links.nth(index)).toHaveClass(/active/);
      await expect.poll(() => cutOff(names[index]), { message: `${names[index]} at ${w}x${h}` }).toBe(0);
    }
    // From the keyboard: Tab brings each link into view.
    await page.getByRole("link", { name: "Perfect Draw home" }).focus();
    for (const name of names) {
      await page.keyboard.press("Tab");
      await expect(nav.getByRole("link", { name, exact: true })).toBeFocused();
      await expect.poll(() => cutOff(name), { message: `Tab to ${name} at ${w}x${h}` }).toBe(0);
    }
  }
  // On its side a phone has little height: brand, links and bankroll share one row. Turning it keeps the page's link in view.
  await links.last().click();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => cutOff("Settings")).toBe(0);
  expect((await page.locator(".header-inner").boundingBox())!.height).toBe(74);
  // Every link shows at once from an iPad on its side up, beside this bankroll too.
  for (const w of [1180, 1200, 1279, 1280]) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const name of names) await expect.poll(() => cutOff(name), { message: `${name} at ${w}` }).toBe(0);
  }
  // Links the player swiped away stay away when a hand changes the bankroll's width; turning the phone still finds the
  // page's link again after it was in view.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => cutOff("Settings")).toBe(0);
  const resize = (text: string) => page.locator(".bankroll-chip strong").evaluate((node, value) => new Promise<void>(resolve => {
    const box = document.querySelector(".nav-links")!, before = box.clientWidth;
    const observer = new ResizeObserver(() => { if (box.clientWidth === before) return; observer.disconnect(); requestAnimationFrame(() => requestAnimationFrame(() => resolve())); });
    observer.observe(box); node.textContent = value;
  }), text);
  await resize("$12,345,678.90");
  await expect.poll(() => cutOff("Settings")).toBe(0);
  await nav.evaluate(box => new Promise<void>(resolve => { box.addEventListener("scroll", () => requestAnimationFrame(() => resolve()), { once: true }); box.scrollLeft = 0; }));
  await resize("$123,456,789.01");
  expect(await nav.evaluate(box => box.scrollLeft)).toBe(0);
});

test("on an iPhone on its side, the header's color reaches both edges of the screen and its content stays clear of the notch", async ({ page }) => {
  await createPlayTable(page, { mode: "free_play" });
  const box = (selector: string) => page.locator(selector).evaluate(node => { const { left, right } = node.getBoundingClientRect(); return { left, right }; });
  // Like an iPhone Pro's safe areas on its side, but uneven, so a mixed-up side shows; Safari reports them, Chromium has to be told.
  await page.setViewportSize({ width: 874, height: 402 });
  const inset = { left: 62, right: 30 }, cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { ...inset, bottom: 21 } });
  for (const link of ["Machines", "Session room"]) { // the page's color, and the table's felt
    const to = page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: link, exact: true });
    await to.click();
    await expect(to).toHaveClass(/\bactive\b/); // A page opens at its top, which would undo the scroll below.
    for (const bar of [".topline", ".app-header"]) await expect.poll(() => box(bar), `${bar} on ${link}`).toEqual({ left: 0, right: 874 });
    for (const content of [".header-inner", ".main-content"]) expect(await box(content), `${content} on ${link}`).toEqual({ left: inset.left + 32, right: 874 - inset.right - 32 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(874);
  }
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => page.locator(".app-header").evaluate(node => node.getBoundingClientRect().top)).toBe(0);
  await expect(page.getByRole("link", { name: /^Bankroll/ })).toBeInViewport({ ratio: 1 });
});
