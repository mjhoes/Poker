import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { chooseMask, createPlayTable, readPlayState } from "./play-helpers";

// 7♣ 7♦ K♠ 4♥ 2♣ on 8/5 Jacks or Better: at 5 coins the pair is worth 4.068 credits, and keeping the king too costs 0.733.
const HAND = "7c 7d Ks 4h 2c", PAIR = 0b00011, KICKER = 0b00111;
const packagePath = (name: string) => `/@fs${fileURLToPath(new URL(`../../../packages/${name}/src/index.ts`, import.meta.url))}`;
const PACKAGES = { engine: packagePath("engine"), paytables: packagePath("paytables") };
const deal = (page: Page) => page.getByRole("button", { name: "Deal hand", exact: true });

/** A Free Play session on 8/5 Jacks or Better at $1. */
async function startTable(page: Page, lines: 1 | 10) {
  await createPlayTable(page, { mode: "drill" });
  await page.evaluate(async ({ paytables, lines }) => {
    const { getLibraryPayTable } = await import(paytables) as typeof import("@perfect-draw/paytables");
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const { machineService } = await import("/src/services/machines.ts" as string) as typeof import("../src/services/machines");
    const { sessionService } = await import("/src/services/sessions.ts" as string) as typeof import("../src/services/sessions");
    const { walletService } = await import("/src/services/wallets.ts" as string) as typeof import("../src/services/wallets");
    for (const row of await db.records("sessions").toArray()) await sessionService.close(row.id);
    const wallet = await walletService.create({ name: "Dollars", initialCents: 100_000 });
    const machine = await machineService.save({ name: "Dollar 8/5", paytableId: getLibraryPayTable("jacks-or-better-8-5").id, defaultWalletId: wallet.id, denominationCents: 100, coins: 5, lines });
    await sessionService.start({ machineId: machine.id, mode: "free_play" });
  }, { ...PACKAGES, lines });
  await expect(page.getByRole("region", { name: "Dollar 8/5" }).or(page.getByText("Dollar 8/5").first())).toBeVisible();
}
/** Deals, then puts the known hand in the saved session (a real deal is random) and reopens the page on it. */
async function dealKnownHand(page: Page, coins: number) {
  await deal(page).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled({ timeout: 60_000 });
  await page.evaluate(async ({ engine, paytables, cards, coins }) => {
    const { analyzeHandFast, parseHand, standardVariant } = await import(engine) as typeof import("@perfect-draw/engine");
    const { getLibraryPayTable } = await import(paytables) as typeof import("@perfect-draw/paytables");
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const session = (await db.records("sessions").toArray()).find(row => row.status !== "closed")!;
    const table = getLibraryPayTable("jacks-or-better-8-5"), hand = parseHand(cards);
    const analysis = analyzeHandFast(hand, standardVariant.valueVector(table, coins, {}), table.familyId);
    // The rest of the deck in one fixed order for every line; none of it matters to what the hold is worth.
    const drawDecks = session.state.drawDecks.map(() => Array.from({ length: 52 }, (_, card) => card).filter(card => !hand.includes(card)));
    await db.records("sessions").put({ ...session, state: { ...session.state, hand: [...hand], analysis: { ...analysis, valueVector: [...analysis.valueVector] } as unknown as typeof session.state.analysis, drawDecks } });
  }, { ...PACKAGES, cards: HAND, coins });
  await page.reload();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled({ timeout: 60_000 });
}
async function answer(page: Page, mask: number) {
  await chooseMask(page, mask);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  const anyway = page.getByRole("button", { name: "Draw anyway", exact: true });
  await expect(anyway.or(deal(page))).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(deal(page)).toBeVisible();
}
/** Nothing is wider than the screen, or cut off inside the boxes that clip, at each iPhone width and on a desktop. */
async function fits(page: Page, clips: string[] = []) {
  for (const width of [390, 375, 320, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(document.documentElement.scrollWidth)))))).toBe(width);
    for (const selector of clips) for (const over of await page.locator(selector).evaluateAll(nodes => nodes.map(node => node.scrollWidth - node.clientWidth)))
      expect(over, `${selector} at ${width}px`).toBeLessThanOrEqual(0);
  }
}

test("one mistake reads the same, as a percentage of the bet, everywhere it is shown", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await startTable(page, 1);
  await dealKnownHand(page, 5);
  await answer(page, KICKER);

  // The verdict, the ranked holds and their breakdown.
  const grade = page.locator(".grade-mistake");
  await expect(grade.locator(".grade-cost")).toHaveText("Cost 14.7% of your bet ($0.73)");
  const holds = grade.getByRole("list", { name: "Top holds, best first" });
  await expect(holds.locator(".is-best .hold-option-ev")).toHaveText("81.4%");
  await expect(holds.locator(".is-mine .hold-option-ev")).toHaveText("66.7% −14.7%");
  const why = grade.getByRole("region", { name: "Why the best hold beats your hold" });
  await expect(why.locator(".hold-option-why")).toContainText("is worth more by 14.7% of your bet");
  await expect(why.getByRole("img", { name: /^Best: worth 81\.4% of your bet, / })).toBeVisible();
  await why.getByRole("button", { name: "Full breakdown: chances for every hand" }).click();
  await fits(page, [".hold-option-body", ".grade-cost"]);
  // The machine's own amounts stay in credits, and so does what is saved.
  await expect(page.getByLabel("Credit meter")).toContainText("Bet5$5.00");
  const [saved] = (await readPlayState(page)).decisions;
  expect(saved.evLoss).toBeCloseTo(0.733, 3);
  expect(saved.coins).toBe(5);

  // A right answer at 1 coin: the session's cost is a share of the 6 coins bet, not of the machine's 5.
  const side = page.locator(".session-stats .metric-row").filter({ hasText: "Cost of mistakes" });
  await expect(side.locator("strong")).toHaveText("14.7% ($0.73)");
  await page.getByRole("radiogroup", { name: "Credits per line" }).getByRole("radio", { name: "1 credit" }).click();
  await dealKnownHand(page, 1);
  await expect(side.locator("strong")).toHaveText("14.7% ($0.73)"); // the hand in play isn't graded yet
  await answer(page, PAIR);
  await expect(side.locator("strong")).toHaveText("12.2% ($0.73)");

  await page.getByRole("button", { name: "Close session", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session", exact: true }).click();
  const report = page.getByRole("region", { name: "Session report" });
  await expect(report.locator(".report-headline")).toContainText("Mistakes cost 12.2% of your bets ($0.73)");
  await expect(report.locator(".report-miss")).toContainText("Cost 14.7% of your bet ($0.73)");
  await fits(page);

  // Statistics at 5 coins: the cost comes straight off the optimal return.
  const analyzer = await report.locator(".report-miss").getByRole("link", { name: "Open in analyzer" }).getAttribute("href");
  await page.getByRole("link", { name: "Statistics", exact: true }).click();
  await page.getByLabel("Saved paytable").selectOption({ label: "8/5 Jacks or Better" });
  const cost = page.locator(".stats-metric").filter({ hasText: "Cost of mistakes" });
  await expect(cost.locator("strong")).toHaveText("14.653%", { timeout: 60_000 });
  await expect(cost).toContainText("$732.65 per 1,000 hands");
  const row = page.locator(".confusion-table tbody tr");
  await expect(row.getByRole("cell").nth(3)).toHaveText("14.653% ($0.73)");
  await expect(row.getByRole("cell").nth(5)).toHaveText("14.7% ($0.73)");
  await fits(page);

  // The analyzer, from the report's link.
  await page.goto(`/${analyzer}`);
  const results = page.getByRole("region", { name: "Holds ranked" });
  await expect(results.locator(".analyzer-best-value")).toHaveText("Worth 81.4% of your bet ($4.07)", { timeout: 60_000 });
  await expect(results.locator(".analyzer-mine")).toContainText("What you held costs 14.7% of your bet ($0.73).");
  await expect(results.locator(".hold-row.is-best .hold-ev")).toHaveText(/^81\.(4|35)%$/);
  await fits(page);
  expect(errors).toEqual([]);
});

test("on ten lines the percentage is of each line's bet and the dollars cover every line", async ({ page }) => {
  await startTable(page, 10);
  await dealKnownHand(page, 5);
  await answer(page, KICKER);
  await expect(page.locator(".grade-cost")).toHaveText("Cost 14.7% of your bet ($7.33)all 10 lines");
  await expect(page.locator(".session-stats .metric-row").filter({ hasText: "Cost of mistakes" }).locator("strong")).toHaveText("14.7% ($7.33)");
  await fits(page, [".grade-cost", ".hold-option-body"]);
});
