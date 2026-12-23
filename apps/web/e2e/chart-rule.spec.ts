import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import { chooseMask, createPlayTable, readPlayState } from "./play-helpers";

const packagePath = (name: string) => `/@fs${fileURLToPath(new URL(`../../../packages/${name}/src/index.ts`, import.meta.url))}`;
const PACKAGES = { engine: packagePath("engine"), paytables: packagePath("paytables") };
const deal = (page: Page) => page.getByRole("button", { name: "Deal hand", exact: true });
const draw = (page: Page) => page.getByRole("button", { name: /^(Draw|Check answer)$/ });
const rule = (page: Page) => page.locator(".chart-rule");
type Tier = "Beginner" | "Intermediate" | "Expert";
type Feedback = "warn_before_draw" | "show_after_draw" | "silent_report";

/** Five cards of 8/5 Jacks or Better (bit i = card i), what is held, and what each chart has to say about it. */
const FLUSH = { cards: "9h 9c 4h 6h Kh", held: 0b00011, says: "Your chart: line 5, 4 to a Flush, comes before line 6, Low pair." };
const KICKER = { cards: "7c 7d Ks 4h 2c", held: 0b00111, says: "Your chart: line 6, Low pair. Hold the pair alone." };
const INSIDE = { cards: "Qc Jd Ks Ah 9c", held: 0b10111 };
const FOLLOWED = { cards: "Td Jd 2d Ah 4s", held: 0b01010 };

/** A session on a pay table of the library (by slug) or, without one, on 7/5 Jacks entered by hand. */
async function open(page: Page, { slug = "jacks-or-better-8-5" as string | null, mode = "free_play" as "free_play" | "drill", feedback = "show_after_draw" as Feedback, ladder = null as Tier | null } = {}) {
  await createPlayTable(page, { mode: "drill" });
  await page.evaluate(async ({ paytables, slug, mode, feedback, ladder }) => {
    const { getLibraryPayTable } = await import(paytables) as typeof import("@perfect-draw/paytables");
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const { draftFromLibrary, setPerCoin } = await import("/src/paytables/model.ts" as string) as typeof import("../src/paytables/model");
    const { paytableService } = await import("/src/services/paytables.ts" as string) as typeof import("../src/services/paytables");
    const { machineService } = await import("/src/services/machines.ts" as string) as typeof import("../src/services/machines");
    const { sessionService } = await import("/src/services/sessions.ts" as string) as typeof import("../src/services/sessions");
    const { trainingService } = await import("/src/services/training.ts" as string) as typeof import("../src/services/training");
    const { walletService } = await import("/src/services/wallets.ts" as string) as typeof import("../src/services/wallets");
    for (const row of await db.records("sessions").toArray()) await sessionService.close(row.id);
    const paytableId = slug ? getLibraryPayTable(slug).id
      : (await paytableService.saveCustom({ name: "7/5 by hand", draft: setPerCoin(draftFromLibrary("jacks_or_better", "jacks-or-better-8-5"), "FULL_HOUSE", 7) })).id;
    const wallet = await walletService.create({ name: "Dollars", initialCents: 100_000 });
    const machine = await machineService.save({ name: "Rule table", paytableId, defaultWalletId: wallet.id, denominationCents: 100, coins: 5, lines: 1 });
    if (ladder) await trainingService.start({ machineId: machine.id, kind: "ladder", tier: ladder });
    else await sessionService.start({ machineId: machine.id, mode, feedbackMode: feedback });
  }, { ...PACKAGES, slug, mode, feedback, ladder });
  await expect(page.getByRole("heading", { name: "Rule table" })).toBeVisible({ timeout: 60_000 });
  // A ladder teaches its first line before the first hand.
  if (ladder) await page.getByRole("button", { name: "Got it" }).click({ timeout: 60_000 });
}
/** Deals, then puts these cards in the saved hand (a real deal is random), on `table` when it isn't the machine's. */
async function dealHand(page: Page, cards: string, { coins = 5, table = null as string | null } = {}) {
  await deal(page).click();
  await expect(draw(page)).toBeEnabled({ timeout: 60_000 });
  await page.evaluate(async ({ engine, paytables, cards, coins, table }) => {
    const { analyzeHandFast, parseHand, standardVariant } = await import(engine) as typeof import("@perfect-draw/engine");
    const { getLibraryPayTable } = await import(paytables) as typeof import("@perfect-draw/paytables");
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const session = (await db.records("sessions").toArray()).find(row => row.status !== "closed")!;
    const id = session.machineSnapshot.paytableId, pays = table ? getLibraryPayTable(table) : (await db.records("paytables").get(id)) ?? getLibraryPayTable(id);
    const hand = parseHand(cards), analysis = analyzeHandFast(hand, standardVariant.valueVector(pays, coins, {}), pays.familyId);
    const drawDecks = session.state.drawDecks.map(() => Array.from({ length: 52 }, (_, card) => card).filter(card => !hand.includes(card)));
    await db.records("sessions").put({ ...session, state: { ...session.state, hand: [...hand], drawDecks, ...table ? { handPaytableId: pays.id } : {},
      analysis: { ...analysis, valueVector: [...analysis.valueVector] } as unknown as typeof session.state.analysis } });
  }, { ...PACKAGES, cards, coins, table });
  const [first] = cards.split(" ");
  await expect(page.getByRole("group", { name: "Current poker hand. Select cards to hold." }).getByRole("button").first())
    .toHaveAccessibleName(new RegExp(`${({ T: "10" } as Record<string, string>)[first[0]] ?? first[0]}`));
}
async function answer(page: Page, held: number) {
  await chooseMask(page, held);
  await draw(page).click();
}
async function play(page: Page, hand: { cards: string; held: number }, options?: Parameters<typeof dealHand>[2]) {
  await dealHand(page, hand.cards, options);
  await answer(page, hand.held);
  await expect(page.getByRole("heading", { name: "A different hold was stronger" })).toBeVisible();
}
const chooseChart = (page: Page, tier: Tier) => page.evaluate(async tier => {
  const { chooseStrategyChart } = await import("/src/state/app-store.ts" as string) as typeof import("../src/state/app-store");
  await chooseStrategyChart(tier);
}, tier);
/** Nothing is wider than the screen or cut off, at each iPhone width and on a desktop. */
async function fits(page: Page) {
  for (const width of [390, 375, 320, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const over = await page.evaluate(() => new Promise<number[]>(done => requestAnimationFrame(() => requestAnimationFrame(() =>
      done([document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll(".chart-rule, .verdict, .play-table")].map(node => node.scrollWidth - node.clientWidth),
        // Inside the panel's padding, where the grid could have pushed it.
        ...[...document.querySelectorAll(".chart-rule")].map(node => { const box = node.parentElement!, style = getComputedStyle(box); return Math.floor(node.getBoundingClientRect().right - box.getBoundingClientRect().right + parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)); })])))));
    expect(Math.max(...over), `at ${width}px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}
/** Holds back the built-in tables' chart files until `release`: called before the table opens, which is when they're read. */
async function holdCharts(page: Page) {
  const waiting: Route[] = []; let open = false;
  await page.route(/\.charts\.json/, route => { if (open) return route.continue(); waiting.push(route); });
  return { asked: () => waiting.length, release: async () => { open = true; for (const route of waiting.splice(0)) await route.continue(); } };
}

/** The rule in the very frame that shows the next verdict on a miss. */
const withVerdict = (page: Page) => page.evaluate(() => new Promise<string | null>(done => {
  new MutationObserver((_, observer) => {
    if (!document.querySelector(".grade-mistake")) return;
    observer.disconnect(); done(document.querySelector(".chart-rule")?.textContent ?? null);
  }).observe(document.body, { childList: true, subtree: true });
}));

test("a miss names the chart rule that finds the best hold, for each way of missing, on the player's own chart", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await open(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await play(page, FLUSH);
  await expect(rule(page)).toHaveText(FLUSH.says);
  // Right under the verdict, above the ranked holds.
  expect(await page.locator(".grade-mistake").evaluate(node => [...node.children].map(child => child.className.split(" ")[0] || child.tagName))).toEqual(["verdict", "chart-rule", "DIV"]);
  await fits(page);
  // Another chart, another rule, without a new hand; nothing about the hand itself changes.
  const saved = JSON.stringify((await readPlayState(page)).decisions);
  await chooseChart(page, "Expert");
  await expect(rule(page)).toHaveText("Your chart: line 15, 4 to a Flush, comes before line 17, Low pair.");
  await chooseChart(page, "Intermediate");
  await play(page, INSIDE);
  await expect(rule(page)).toHaveText("Your chart: line 21, 4 to an Inside Straight (4 high cards), comes before line 26, 4 to an Inside Straight (3 high cards).");
  await fits(page);
  await chooseChart(page, "Beginner");
  await expect(rule(page)).toHaveText("Your chart: line 10 lists 4 to an Inside Straight (4 high cards) before 4 to an Inside Straight (3 high cards).");
  await play(page, KICKER);
  await expect(rule(page)).toHaveText(KICKER.says);
  await play(page, { cards: KICKER.cards, held: 0b01000 });
  await expect(rule(page)).toHaveText("Your chart: line 6, Low pair. Your hold isn't on the chart.");
  // The chart is wrong here: never given as the reason.
  await play(page, FOLLOWED);
  await expect(rule(page)).toHaveText("You followed your chart (line 12, Unsuited AJ), but it's wrong for this hand. Expert line 43 is right: 2 to a Royal (J–10).");
  await fits(page);
  await play(page, { cards: "4c Kc 9s Tc 5s", held: 0b01011 });
  await expect(rule(page)).toHaveText("Your chart is wrong for this hand: it says line 13, 2 to a Royal (K–10). Expert is wrong here too.");
  await chooseChart(page, "Expert");
  await expect(rule(page)).toHaveText("Your chart is wrong for this hand: it says line 49, 2 to a Royal (K–10).");
  // A best hold gets no rule.
  await dealHand(page, KICKER.cards);
  await answer(page, 0b00011);
  await expect(page.getByRole("heading", { name: "Optimal hold" })).toBeVisible();
  await expect(rule(page)).toHaveCount(0);
  // The rule is the same after a reload and nothing about it was saved.
  await play(page, FLUSH);
  await page.reload();
  await expect(rule(page)).toHaveText("Your chart: line 15, 4 to a Flush, comes before line 17, Low pair.", { timeout: 30_000 });
  const state = await readPlayState(page);
  expect(JSON.stringify(state.decisions.filter(row => saved.includes(row.id)))).toBe(saved);
  expect(JSON.stringify(state)).not.toContain("comes before");
  expect(errors).toEqual([]);
});

test("the first miss shows its rule with the verdict, without the engine and without saving anything", async ({ page }) => {
  await open(page, { mode: "drill" });
  await dealHand(page, KICKER.cards);
  await chooseMask(page, KICKER.held);
  // Every call to the engine from here on, by name.
  await page.evaluate(async () => {
    const { engineClient } = await import("/src/worker/client.ts" as string) as typeof import("../src/worker/client");
    const client = engineClient() as unknown as Record<string, (...args: unknown[]) => unknown>, calls: string[] = [];
    for (const [name, call] of Object.entries(client)) client[name] = (...args) => { calls.push(name); return call(...args); };
    Object.assign(window, { engineCalls: calls });
  });
  const calls = () => page.evaluate(() => (window as unknown as { engineCalls: string[] }).engineCalls);
  const analyses = () => page.evaluate(async () => {
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    return db.records("analyses").count();
  });
  const shown = withVerdict(page);
  await draw(page).click();
  expect(await shown).toBe(KICKER.says);
  await page.waitForTimeout(1500); // longer than reading and saving a whole analysis takes
  // `warmOffline` only downloads the table's file for later, once per table opened.
  expect((await calls()).filter(name => name !== "warmOffline")).toEqual([]);
  expect(await analyses()).toBe(0);
  await deal(page).click();
  await expect(draw(page)).toBeEnabled();
  expect((await calls()).filter(name => name !== "warmOffline")).toEqual(["prepareRound"]);
});

test("the first rule on a table waits for its charts without holding up play, and none shows for a hand it isn't about", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const charts = await holdCharts(page);
  await open(page);
  await play(page, FLUSH);
  expect(charts.asked()).toBeGreaterThan(0);
  await expect(rule(page)).toHaveText("");
  // Room is kept for it, so the holds below don't move when it comes.
  const top = () => page.locator(".grade-mistake .hold-options").evaluate(node => Math.round(node.getBoundingClientRect().top + scrollY));
  const before = await top();
  // The next hand is dealt before the charts come, and it's another one.
  await dealHand(page, KICKER.cards);
  await charts.release();
  await page.waitForFunction(async () => {
    const { readyCharts } = await import("/src/table/ready-charts.ts" as string) as typeof import("../src/table/ready-charts");
    return !!await readyCharts("02aafeb5aab773838c6b88bb25c015998b81bec15181587c1250acf58e49f69c");
  });
  await expect(rule(page)).toHaveCount(0); // not answered yet
  await answer(page, KICKER.held);
  await expect(rule(page)).toHaveText(KICKER.says);
  await play(page, FLUSH);
  await expect(rule(page)).toHaveText(FLUSH.says);
  expect(Math.abs(await top() - before)).toBeLessThanOrEqual(1);
});

test("a hand on another of the Switcher's tables gets that table's chart", async ({ page }) => {
  await open(page);
  await chooseChart(page, "Intermediate");
  await play(page, INSIDE);
  await expect(rule(page)).toContainText("line 21, ");
  await play(page, INSIDE, { table: "jacks-or-better-9-6" });
  await expect(rule(page)).toHaveText("Your chart: line 22, 4 to an Inside Straight (4 high cards), comes before line 29, 4 to an Inside Straight (3 high cards).");
});

test("fewer than five coins, or a quiet session, shows no rule", async ({ page }) => {
  await open(page);
  await page.getByRole("radiogroup", { name: "Credits per line" }).getByRole("radio", { name: "4 credits" }).click();
  await play(page, KICKER, { coins: 4 });
  await expect(page.locator(".grade-cost")).toBeVisible();
  await expect(rule(page)).toHaveCount(0);
  // The bet chosen for the next hand doesn't count, only the one this hand was played at.
  await page.getByRole("radiogroup", { name: "Credits per line" }).getByRole("radio", { name: "5 credits" }).click();
  await expect(rule(page)).toHaveCount(0);
  await play(page, KICKER);
  await expect(rule(page)).toHaveText(KICKER.says);
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: /report|quiet/i }).first().click();
  await page.keyboard.press("Escape");
  await expect(rule(page)).toHaveCount(0);
  await dealHand(page, FLUSH.cards);
  await answer(page, FLUSH.held);
  await expect(deal(page)).toBeVisible();
  await expect(page.locator(".grade")).toHaveCount(0);
  await expect(rule(page)).toHaveCount(0);
});

test("a pay table without charts shows none and doesn't start building them; once built, the rule is there", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page, { slug: null });
  await play(page, KICKER);
  await expect(page.locator(".grade-cost")).toBeVisible();
  const engine = (work: "hasStrategyCharts" | "loadAnalysis") => page.evaluate(async work => {
    const { engineClient } = await import("/src/worker/client.ts" as string) as typeof import("../src/worker/client");
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const { machineSnapshot: { paytableId } } = (await db.records("sessions").toArray()).find(row => row.status !== "closed")!;
    const started = performance.now(), found = !!await engineClient()[work](paytableId);
    return { found, ms: performance.now() - started };
  }, work);
  // The engine answers at once, so it isn't busy with a chart, and there is none.
  const asked = await engine("hasStrategyCharts");
  expect(asked.found).toBe(false); expect(asked.ms).toBeLessThan(3000);
  await expect(rule(page)).toHaveCount(0);
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(deal(page)).toBeEnabled();
  expect((await engine("loadAnalysis")).found).toBe(true);
  await play(page, KICKER);
  await expect(rule(page)).toHaveText(KICKER.says);
});

test("a chart file that can't be read leaves the verdict alone", async ({ page }) => {
  await page.route(/\/analyses\//, route => route.abort());
  await open(page);
  // No room is kept for a rule that isn't coming, on this miss or the next, so nothing moves.
  await page.evaluate(() => {
    const seen = window as unknown as { rules: number }; seen.rules = 0;
    new MutationObserver(() => { seen.rules += document.querySelectorAll(".chart-rule").length; }).observe(document.body, { childList: true, subtree: true });
  });
  for (const hand of [KICKER, FLUSH, KICKER]) await play(page, hand);
  await expect(page.locator(".grade-cost")).toHaveText("Cost 14.7% of your bet ($0.73)");
  expect(await page.evaluate(() => (window as unknown as { rules: number }).rules)).toBe(0);
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(page.locator(".play-error")).toHaveCount(0);
  // It is looked for again: once the file can be read, the rules are back.
  await page.unroute(/\/analyses\//);
  await play(page, FLUSH);
  await expect(rule(page)).toHaveText(FLUSH.says);
});

test("warn before draw: the rule comes under the two choices and never moves them", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const charts = await holdCharts(page);
  await open(page, { feedback: "warn_before_draw" });
  await dealHand(page, FLUSH.cards);
  await expect(rule(page)).toHaveCount(0);
  await answer(page, FLUSH.held);
  const review = page.locator(".grade-review");
  const best = review.getByRole("button", { name: "Use best hold", exact: true }), anyway = review.getByRole("button", { name: "Draw anyway", exact: true });
  await expect(anyway).toBeVisible();
  const places = async () => [await best.boundingBox(), await anyway.boundingBox()];
  const before = await places();
  await charts.release();
  await expect(rule(page)).toHaveText(FLUSH.says, { timeout: 30_000 });
  expect(await places()).toEqual(before);
  await fits(page);
  // Two fast taps on "Draw anyway" play the hand once, as answered, and the rule stays with it.
  await anyway.dblclick();
  await expect(page.locator(".grade-mistake .chart-rule")).toHaveText(FLUSH.says);
  const { decisions } = await readPlayState(page);
  expect(decisions.map(row => [row.chosenMask, row.isCorrection])).toEqual([[FLUSH.held, false]]);
  // Taking the best hold ends the review, and the rule with it.
  await dealHand(page, KICKER.cards);
  await answer(page, KICKER.held);
  await expect(rule(page)).toHaveText(KICKER.says);
  await best.click();
  await expect(rule(page)).toHaveCount(0);
});

test("Rapid Drill by keyboard: the rule is there with the verdict, and Enter still deals the next hand", async ({ page }) => {
  await open(page, { mode: "drill" });
  await play(page, FLUSH);
  await expect(rule(page)).toHaveText(FLUSH.says);
  await expect(rule(page)).toHaveAttribute("aria-live", "polite");
  await dealHand(page, KICKER.cards);
  await page.locator(".session-side").click({ position: { x: 2, y: 2 } });
  for (const key of ["1", "2", "3"]) await page.keyboard.press(key);
  await expect(page.getByRole("group", { name: "Current poker hand. Select cards to hold." }).getByRole("button", { pressed: true })).toHaveCount(3);
  const shown = withVerdict(page);
  await page.keyboard.press("Enter");
  expect(await shown).toBe(KICKER.says);
  await page.keyboard.press("Enter");
  await expect(draw(page)).toBeEnabled();
  await expect(rule(page)).toHaveCount(0);
});

test("a Strategy Ladder cites its own chart, by name when it isn't the player's", async ({ page }) => {
  await open(page, { ladder: "Expert" });
  await play(page, FLUSH);
  await expect(rule(page)).toHaveText("The ladder's Expert chart: line 15, 4 to a Flush, comes before line 17, Low pair.");
  await chooseChart(page, "Expert");
  await expect(rule(page)).toHaveText("Your chart: line 15, 4 to a Flush, comes before line 17, Low pair.");
});

test("in a Strategy Ladder the lesson, the note and the rule name the same line, and none of them before the answer", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, { ladder: "Expert" });
  // Well up the chart, so the hands practice many lines: the newest one and those before it.
  const { newest } = await page.evaluate(async () => {
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const session = (await db.records("sessions").toArray()).find(row => row.status !== "closed")!, ladder = session.training!.ladder!, step = 25;
    await db.records("sessions").put({ ...session, training: { ...session.training!, ladder: { ...ladder, step, taught: step, fresh: 0 } } });
    return { newest: ladder.lines[step - 1] + 1 };
  });
  const note = page.getByRole("region", { name: "Training plan" }), lines = new Set<number>();
  await expect(note).toContainText(`Line ${newest} of `);
  for (let hand = 0; hand < 12; hand++) {
    await deal(page).click();
    await expect(draw(page)).toBeEnabled({ timeout: 60_000 });
    // Not on the table, not in the note, not to a screen reader. The note's heading is only the place on the chart.
    await expect(rule(page)).toHaveCount(0);
    await expect(note).toContainText("This hand's line shows after your answer.");
    await expect(page.locator(".play-instruction")).toContainText(`Mixed practice: lines 1 to ${newest}.`);
    expect(await page.locator(".session-workspace").evaluate(node => [node.textContent!, ...[...node.querySelectorAll("[aria-label]")].map(item => item.getAttribute("aria-label")!)].join("\n").replace(/Line \d+ of \d+/, "")))
      .not.toMatch(/\bline \d/i);
    await draw(page).click(); // holding nothing: a miss
    await expect(rule(page)).toHaveText(/^The ladder's Expert chart: line \d+/);
    const line = Number((await rule(page).textContent())!.match(/line (\d+)/)![1]);
    await expect(note).toContainText(`This hand: line ${line} (${line === newest ? "new" : "review"}).`);
    lines.add(line);
  }
  expect(lines.size).toBeGreaterThan(1);
  // The newest line's lesson gives that number too, and its example's hold comes before a lower line.
  await note.getByRole("button", { name: "Show the lesson again" }).click();
  await expect(page.getByRole("region", { name: /Learn this line/ })).toContainText(`Line ${newest}, `, { timeout: 60_000 });
});
