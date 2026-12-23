import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { chooseMask, createPlayTable, readPlayState } from "./play-helpers";

/** Deal a Rapid Drill hand and answer it: with the best hold, or by drawing five (often a mistake). */
async function drillHand(page: Page, best: boolean, next: string | RegExp = "Deal hand") {
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await answerHand(page, best, next);
}
async function answerHand(page: Page, best: boolean, next: string | RegExp = "Deal hand") {
  const check = page.getByRole("button", { name: "Check answer", exact: true });
  await expect(check).toBeEnabled();
  if (best) {
    const state = await readPlayState(page);
    const session = state.sessions.filter(row => row.status !== "closed").sort((a, b) => b.updatedAt - a.updatedAt)[0];
    await chooseMask(page, session.state.analysis!.best.mask);
  }
  await check.click();
  await expect(page.getByRole("button", { name: next, exact: true })).toBeEnabled();
}
/** The Strategy Ladder's lesson for a new line, and reading it: that deals its first hand. */
const lessonFor = (page: Page, line: number) => page.getByRole("region", { name: new RegExp(`Learn this line.* Line ${line}\\b`) });
/** Holds a key down, repeating as a keyboard does, until `done` and for another half a second. */
async function holdKey(page: Page, key: string, done: () => Promise<void>) {
  let held = true;
  await page.keyboard.down(key);
  const repeating = (async () => { while (held) { await page.waitForTimeout(30); await page.keyboard.down(key); } })();
  try { await done(); await page.waitForTimeout(500); }
  finally { held = false; await repeating; await page.keyboard.up(key); }
}
async function readLesson(page: Page, line: number) {
  await expect(lessonFor(page, line).getByRole("img", { name: /^Example hand: / })).toBeVisible({ timeout: 60_000 });
  await lessonFor(page, line).getByRole("button", { name: `Practice line ${line}` }).click();
  await expect(page.getByRole("button", { name: "Check answer", exact: true })).toBeEnabled();
}
const openSession = async (page: Page) => (await readPlayState(page)).sessions.filter(row => row.status !== "closed").sort((a, b) => b.startedAt - a.startedAt)[0];

test("adaptive training: cards from play, a review of set length with Another round, close calls and the weakness trainer", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  // Fake time starts at the real time: the engine worker keeps the real clock, and Statistics ignores "future" hands.
  await page.clock.install();
  await createPlayTable(page, { mode: "drill" });
  for (let hand = 0; hand < 8; hand++) await drillHand(page, false);
  const mistakes = (await readPlayState(page)).decisions.filter(row => row.evLoss > 1e-9).length;
  expect(mistakes).toBeGreaterThan(0);

  // Every hand made or updated a card; mistakes come back in 10 minutes. The page says which trainer is for what.
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Nothing due now" })).toBeVisible({ timeout: 60_000 }); // the first visit builds the table's training data in the engine
  const which = page.getByRole("region", { name: "Do the review daily, then the Weakness Trainer if you have time." });
  await expect(which).toContainText("Today's review keeps everything fresh.");
  await expect(which).toContainText("The Weakness Trainer fixes particular mistakes.");
  await expect(page.getByText(/^A review is 50 hands: the cards due now/)).toBeVisible();
  const cards = page.getByRole("table").last().getByRole("row");
  await expect(cards.nth(1)).toBeVisible();
  await expect(page.getByRole("table").last()).toContainText("In 10 min");

  // A review's length is adjustable.
  await page.getByLabel("Hands per review").fill("10");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start review (10 hands)" })).toBeVisible();

  // Eleven minutes later the mistakes are due: the review deals them first, then fills its 10 hands.
  await page.clock.fastForward(11 * 60_000);
  await page.reload();
  const dueHeading = page.getByRole("heading", { name: /^\d+ due now$/ });
  await expect(dueHeading).toBeVisible({ timeout: 60_000 }); // a reload starts the engine afresh: it builds the training data again
  const due = Number((await dueHeading.textContent())!.match(/\d+/)![0]);
  expect(due).toBeLessThanOrEqual(mistakes);
  await page.getByRole("button", { name: "Start review (10 hands)" }).click();
  const note = page.getByRole("region", { name: "Training plan" });
  await expect(page.locator(".session-eyebrow")).toContainText("Review");
  // A review in progress lives in the table's top line ("1/10 · 2 due"), not in a box above the table.
  const tag = page.locator(".play-topline .review-tag");
  const dueText = (count: number) => count ? `, ${count} due ${count === 1 ? "hand" : "hands"} left` : "";
  await expect(note).toHaveCount(0);
  await expect(tag).toHaveAttribute("aria-label", `Hand 1 of 10${dueText(due)}`);
  await expect(tag).toHaveText(`1/10${due ? `${due} due` : ""}`);
  for (let hand = 0; hand < due; hand++) {
    await page.getByRole("button", { name: "Deal hand", exact: true }).click();
    await expect(page.getByRole("button", { name: "Check answer", exact: true })).toBeVisible();
    expect((await openSession(page)).training?.review?.pending?.reason).toBe("due");
    // Nothing says why this hand was dealt unless asked: no reason, and the due count holds until it's answered.
    const why = page.getByRole("button", { name: "Why this hand?" });
    await expect(why).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("note")).toHaveCount(0);
    await expect(tag).toHaveAttribute("aria-label", `Hand ${hand + 1} of 10${dueText(due - hand)}`);
    // Asked: why it was dealt, never which hold is best. A new deal hides it again.
    if (hand < 2) {
      await why.click();
      await expect(page.getByRole("note")).toContainText("A hand that's due for review.");
      await expect(page.getByRole("button", { name: "Hide why this hand was dealt" })).toHaveAttribute("aria-expanded", "true");
    }
    const state = await openSession(page);
    await chooseMask(page, state.state.analysis!.best.mask);
    await page.getByRole("button", { name: "Check answer", exact: true }).click();
    await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeEnabled();
    await expect(tag).toHaveAttribute("aria-label", `Hand ${hand + 2} of 10${dueText(due - hand - 1)}`);
  }
  // No due hands left: the count leaves the top line.
  await expect(tag.locator(".review-tag-due")).toHaveCount(0);
  for (let hand = due; hand < 10; hand++) await drillHand(page, true);
  await expect(note).toContainText("Review done: 10 hands");
  await expect(note).toContainText(`${due} due ${due === 1 ? "hand" : "hands"} reviewed, 0 misses.`);
  await expect(tag).toHaveAttribute("aria-label", "Hand 10 of 10");
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("That's this review's 10 hands.");
  await note.getByRole("button", { name: "Another round (10 hands)" }).click();
  await drillHand(page, true);
  await expect(tag).toHaveAttribute("aria-label", /^Hand 12 of 20/);

  await page.getByRole("link", { name: "Train", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Nothing due now" })).toBeVisible();

  // Close calls: every hand's best two holds are within the slider's gap (0.10 credits per coin × 5 coins).
  await page.getByRole("button", { name: "Start Close Calls" }).click();
  await expect(page.locator(".session-eyebrow")).toContainText("Close Calls");
  for (let hand = 0; hand < 3; hand++) {
    await page.getByRole("button", { name: "Deal hand", exact: true }).click();
    await expect(page.getByRole("button", { name: "Check answer", exact: true })).toBeEnabled();
    expect((await openSession(page)).state.analysis!.gapToSecond).toBeLessThanOrEqual(0.5 + 1e-9);
    await page.getByRole("button", { name: "Check answer", exact: true }).click();
    await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeEnabled();
  }

  // The Weakness Trainer starts from your costliest mistakes on this table, each with its run of right answers.
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await expect(page.getByRole("region", { name: "Your costliest mistakes" }).getByRole("listitem").first()).toContainText(/\d+ of 10 in a row/);
  await page.getByRole("button", { name: "Start Weakness Trainer" }).click();
  await expect(page.locator(".session-eyebrow")).toContainText("Weakness Trainer");
  // In play it lives in the table's top line ("4 pairs"), no box above the table; the list button opens its pairs.
  await expect(page.getByRole("region", { name: "Training plan" })).toHaveCount(0);
  await expect(page.locator(".play-topline .weakness-tag")).toHaveAttribute("aria-label", /^\d+ pairs? to fix$/);
  const listButton = page.getByRole("button", { name: "Your costliest mistakes", exact: true });
  await listButton.click();
  const strip = page.getByRole("region", { name: "Your costliest mistakes" });
  const firstPair = strip.getByRole("listitem").first();
  await expect(firstPair).toContainText(" not ");
  await expect(firstPair.getByRole("img", { name: /^\d+ of 10 right in a row$/ })).toContainText(/\d+\/10$/);
  // It stays open from hand to hand until closed.
  await drillHand(page, true);
  expect((await openSession(page)).training?.targets?.length).toBeGreaterThan(0);
  await expect(strip).toBeVisible();
  await page.getByRole("button", { name: "Hide your costliest mistakes", exact: true }).first().click();
  await expect(strip).toHaveCount(0);
  await expect(listButton).toHaveAttribute("aria-expanded", "false");

  // The closed session's report lists each pair in full: the best hold, your hold and its run.
  await page.getByRole("button", { name: "Close session", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session", exact: true }).click();
  const pairs = page.getByRole("region", { name: "Training plan" }).getByRole("listitem");
  await expect(pairs.first()).toContainText("your hold: ");
  await expect(pairs.first().getByLabel(/^\d+ of 10 right in a row$/)).toHaveText(/^\d+\/10$/);
  expect(errors).toEqual([]);
});

test("quiet feedback stays quiet on Train: an open quiet session's cards show no results until it closes", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page);
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: "Silent report", exact: true }).click();
  await expect(page.getByRole("button", { name: "Silent report", exact: true })).toHaveAttribute("aria-pressed", "true");
  // One hand, held wrong on purpose.
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  const analysis = (await openSession(page)).state.analysis!;
  await chooseMask(page, analysis.results.find(result => result.ev < analysis.best.ev - 1e-9)!.mask);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeEnabled();
  expect((await openSession(page)).state.feedbackMode).toBe("silent_report");

  // Before closing: the card is there, but not its result or its 10-minute relearn, and the Weakness Trainer doesn't
  // list the mistake (PR #9 reviews).
  await page.getByRole("link", { name: "Train", exact: true }).click();
  const cards = page.getByRole("region", { name: "Every best-hold category you've played" });
  await expect(cards).toContainText("1 card holds hands from an open session with quiet feedback. Its results show here when you close it.", { timeout: 60_000 }); // the first visit builds the table's training data in the engine
  const row = cards.getByRole("row").nth(1);
  await expect(row).toContainText("Hidden");
  await expect(row).toContainText("After your quiet session");
  await expect(row).not.toContainText("0 of 1");
  await expect(row).not.toContainText("In 10 min");
  const weakness = page.getByRole("region", { name: "Your costliest mistakes" });
  await expect(weakness).toContainText("No costly mistakes on this table yet.");
  await expect(weakness).toContainText("Hands from your open session with quiet feedback join this list when you close it.");
  await expect(weakness.getByRole("listitem")).toHaveCount(0);

  // Close it while Train stays open: the cards and the weakness list catch up without leaving the page.
  const quietId = (await openSession(page)).id;
  await page.evaluate(async id => {
    const { sessionService } = await import("/src/services/sessions.ts" as string) as typeof import("../src/services/sessions");
    await sessionService.close(id);
  }, quietId);
  await expect(row).toContainText("0 of 1");
  await expect(row).toContainText("In 10 min");
  await expect(cards).not.toContainText("open session with quiet feedback");
  await expect(weakness.getByRole("listitem")).toHaveCount(1);
  await expect(weakness).not.toContainText("join this list when you close it");
  expect(errors).toEqual([]);
});

test("Mastered waits for a hand type's open mistake: on Train, on its heuristic card, and still a Weakness Trainer target", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page, { mode: "drill" });
  // Draw five until that throws away a pair (a hand type with no variants).
  const missed = async () => (await readPlayState(page)).decisions.find(row => ["LP", "HP"].includes(row.bestLabel));
  while (!await missed()) await drillHand(page, false);
  const { bestLabel } = (await missed())!;
  /** Hundreds of easy hands of that type and of another one; then, for `fixed`, its missed hand answered right ten times. */
  const history = (fixed: boolean) => page.evaluate(async ({ label, fixed, shared }) => {
    const { newId } = await import(shared) as typeof import("@perfect-draw/shared");
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const cards = await db.table("categoryMastery").toArray(), card = cards.find(row => row.label === label);
    if (fixed) {
      const mistake = (await db.table("decisions").toArray()).find(row => row.bestLabel === label && row.evLoss > 1e-9);
      for (let index = 0; index < 10; index++) await db.table("decisions").add({ ...mistake, id: newId(), createdAt: Date.now(), chosenLabel: label, chosenMask: mistake.bestMask, chosenEv: mistake.bestEv, evLoss: 0 });
    }
    await db.table("categoryMastery").put({ ...card, alpha: card.alpha + 1000, updatedAt: Date.now() });
    if (!fixed) await db.table("categoryMastery").put({ ...card, id: newId(), label: "FH", alpha: 200, beta: 1, evLostTotal: 0, updatedAt: Date.now() });
  }, { label: bestLabel, fixed, shared: `/@fs${fileURLToPath(new URL("../../../packages/shared/src/index.ts", import.meta.url))}` });
  await history(false);

  await page.getByRole("link", { name: "Train", exact: true }).click();
  const cards = page.getByRole("region", { name: "Every best-hold category you've played" });
  await expect(cards).toContainText("Mastered = under 2% mistakes over 30+ hands, and none left to fix on this table.");
  const type = cards.getByRole("row").filter({ hasText: /1,0\d\d of 1,0\d\d/ }), other = cards.getByRole("row").filter({ hasText: "199 of 199" });
  await expect(other).toContainText("Mastered", { timeout: 60_000 }); // the first visit builds the table's training data in the engine
  await expect(type).toBeVisible();
  await expect(type).not.toContainText("Mastered");
  await expect(page.getByRole("region", { name: "Your costliest mistakes" }).getByRole("listitem").filter({ hasText: "0 of 10 in a row" }).first()).toBeVisible();

  await page.getByRole("link", { name: "Heuristics", exact: true }).click();
  await page.getByRole("button", { name: "Make cards from my mistakes" }).click();
  await expect(page.getByRole("status").filter({ hasText: /from your \d+ costliest mistake/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("article").first()).toBeVisible();
  await expect(page.getByRole("article").filter({ hasText: "Mastered" })).toHaveCount(0);

  // Ten of its hands in a row right: fixed, so both pages say Mastered, without a reload and after one.
  await history(true);
  await expect(page.getByText("Mastered (1)")).toBeVisible();
  await expect(page.getByRole("article").filter({ hasText: "Mastered" })).toHaveCount(1);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await expect(cards.getByRole("row").filter({ hasText: /2,0\d\d of 2,0\d\d/ })).toContainText("Mastered");
  await page.reload();
  await expect(cards.getByRole("row").filter({ hasText: /2,0\d\d of 2,0\d\d/ })).toContainText("Mastered", { timeout: 60_000 });
  expect(errors).toEqual([]);
});

test("a kicker kept with a low pair is named wherever the mistake is: at the table, in the report, Statistics and the Weakness Trainer", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page, { mode: "drill" });
  // A drill of low pairs only.
  await page.evaluate(async () => {
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const { sessionService } = await import("/src/services/sessions.ts" as string) as typeof import("../src/services/sessions");
    const { statsService } = await import("/src/services/statistics.ts" as string) as typeof import("../src/services/statistics");
    const [session] = await db.table("sessions").toArray();
    await sessionService.close(session.id);
    await statsService.train({ machineId: session.machineId, label: "LP" });
  });
  await expect(page.getByRole("region", { name: "Focused Rapid Drill" })).toBeVisible({ timeout: 60_000 });
  const fits = async () => {
    for (const width of [390, 375, 320, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      // Measured once drawn: Statistics' charts take the new width in the frame after the change, just before it shows.
      expect(await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(document.documentElement.scrollWidth)))))).toBe(width);
    }
  };
  /** The best hold is the bare pair; `extra` more cards are kept with it. */
  const answer = async (extra: number) => {
    await page.getByRole("button", { name: "Deal hand", exact: true }).click();
    const check = page.getByRole("button", { name: "Check answer", exact: true });
    await expect(check).toBeEnabled({ timeout: 60_000 });
    const pair = (await openSession(page)).state.analysis!.best.mask;
    await chooseMask(page, [0, 1, 2, 3, 4].filter(index => !(pair & (1 << index))).slice(0, extra).reduce((mask, index) => mask | (1 << index), pair));
    await check.click();
    await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeEnabled();
  };
  await answer(1);
  const holds = page.getByRole("list", { name: "Top holds, best first" });
  await expect(holds.locator(".is-best .hold-option-name")).toHaveText("Low pair");
  await expect(holds.locator(".is-mine .hold-option-name")).toHaveText("Low pair + kicker");
  await fits();
  await answer(0);
  await answer(1);

  await page.getByRole("button", { name: "Close session", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session", exact: true }).click();
  const report = page.getByRole("region", { name: "Session report" });
  const strips = report.locator(".report-miss").first().locator(".hold-strip-text strong");
  await expect(strips).toHaveText(["Low pair (Tens or lower) + kicker", "Low pair (Tens or lower)"]);
  const repeated = report.locator(".report-section").filter({ hasText: "MOST REPEATED MISTAKES" }).locator(".list-main strong");
  await expect(repeated).toHaveText("Low pair (Tens or lower) → Low pair (Tens or lower) + kicker");
  await fits();
  // The end of the name is what tells the holds apart: it wraps on a phone, and isn't cut off.
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await repeated.evaluate(node => node.scrollWidth <= node.clientWidth && getComputedStyle(node).whiteSpace === "normal")).toBe(true);
  await page.setViewportSize({ width: 1280, height: 844 });
  // Labels are what's saved, as before: cards, targets and Statistics are keyed by them.
  const closed = (await readPlayState(page)).sessions.find(row => row.summary.errors === 2)!;
  expect(closed.summary.mistakeCounts).toEqual({ "LP → LP": 2 });

  // Statistics keeps one row for the two labels, right answer included, and says which hold the mistakes were.
  await page.getByRole("link", { name: "Statistics", exact: true }).click();
  const row = page.locator(".confusion-table tbody tr");
  await expect(row).toHaveCount(1, { timeout: 60_000 });
  await expect(row.getByRole("rowheader")).toHaveText("Low pair (Tens or lower)");
  await expect(row.getByRole("cell").first()).toHaveText("Low pair (Tens or lower) + kicker · when wrong");
  await expect(row.getByRole("cell").nth(1)).toHaveText("3");
  await expect(row.getByRole("cell").nth(2)).toHaveText("2");
  await fits();

  await page.getByRole("link", { name: "Train", exact: true }).click();
  const weakness = page.getByRole("region", { name: "Your costliest mistakes" });
  await expect(weakness.getByRole("listitem")).toHaveText("Low pair (Tens or lower)your hold: Low pair (Tens or lower) + kicker · 0 of 10 in a row", { timeout: 60_000 });
  await fits();
  await page.getByRole("button", { name: "Start Weakness Trainer" }).click();
  await page.getByRole("button", { name: "Your costliest mistakes", exact: true }).click();
  const strip = page.locator(".weakness-row-names");
  await expect(strip).toHaveText("Low pair not Low pair + kicker");
  await fits();
  // Saved with the session: still named after a reload, and in its closed report.
  await page.reload();
  await page.getByRole("button", { name: "Your costliest mistakes", exact: true }).click();
  await expect(strip).toHaveText("Low pair not Low pair + kicker");
  await page.getByRole("button", { name: "Close session", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session", exact: true }).click();
  await expect(page.locator(".weakness-pairs li > div")).toHaveText("Low pair (Tens or lower)your hold: Low pair (Tens or lower) + kicker");
  await fits();
  // A rule can't say "the pair, not the pair with a kicker", so no heuristic card pretends to.
  await page.getByRole("link", { name: "Heuristics", exact: true }).click();
  await page.getByRole("button", { name: "Make cards from my mistakes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "which cards to keep" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("article")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Strategy Ladder: choose a chart, climb its first line at max bet, and carry on later", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  const panel = page.getByRole("region", { name: "Climb a strategy chart" });
  await expect(panel.getByRole("button", { name: "Beginner", exact: true })).toHaveAttribute("aria-pressed", "true"); // the chart everyone starts on
  const progress = panel.getByRole("group", { name: "Ladder progress" });
  await expect(progress).toContainText(/^Line 1 of \d+/, { timeout: 60_000 }); // the first visit builds the table's training data in the engine
  await expect(progress).toContainText("0 of 15 learned");
  await expect(panel).toContainText(/Your chart everywhere in the app: 15 lines\. Followed exactly, it returns \d+\.\d{3}% \(perfect play: \d+\.\d{3}%\)\./);
  await expect(panel).not.toContainText("You also have progress");
  await panel.getByRole("button", { name: "Start ladder" }).click();

  await expect(page.locator(".session-eyebrow")).toContainText("Strategy Ladder");
  const note = page.getByRole("region", { name: "Training plan" });
  await readLesson(page, 1);
  await expect(note).toContainText("STRATEGY LADDER · BEGINNER CHART");
  await expect(note).toContainText(/Line 1 of 15(?!:)/); // its name would answer the hand
  // Four right in a row on line 1 climbs to the next line.
  for (let hand = 0; hand < 4; hand++) {
    await (hand ? drillHand : answerHand)(page, true, hand < 3 ? "Deal hand" : "Learn line 2");
    expect((await openSession(page)).state.handCoins).toBe(5);
  }
  await expect(page.locator(".bet-controls")).toContainText("Strategy charts are for max bet");
  await expect(note).toContainText(/1 of \d+ learned/);
  await expect(note).not.toContainText(/Line 1 of/);
  expect((await openSession(page)).training?.ladder).toMatchObject({ tier: "Beginner", step: 2, streak: 0 });

  // Back on Train: the Beginner ladder continues from here; another chart starts at its own first line.
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await expect(progress).toContainText("1 of 15 learned");
  await expect(panel.getByRole("button", { name: "Continue ladder" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Start over" })).toBeVisible();
  await panel.getByRole("button", { name: "Expert", exact: true }).click();
  await expect(progress).toContainText(/^Line 1 of (?!15)\d+/);
  await expect(panel.getByRole("button", { name: "Start ladder" })).toBeVisible();
  await expect(panel).toContainText("You also have progress on the Beginner chart: 1 of 15 learned.");

  // The open ladder keeps the chart it was started with, whatever is chosen now.
  await page.goto("/#/session");
  await expect(note).toContainText("STRATEGY LADDER · BEGINNER CHART");
  await page.getByRole("button", { name: "Learn line 2" }).click();
  await readLesson(page, 2);
  await answerHand(page, true);
  expect((await openSession(page)).training?.ladder).toMatchObject({ tier: "Beginner", step: 2 });

  // One choice everywhere, kept across a reload: the analyzer and the printed strategy are on Expert too.
  await page.goto("/#/analyze?hand=AsAc8d8h3c");
  await page.reload();
  await expect(page.getByRole("region", { name: "Strategy chart" }).locator(".citation-where")).toContainText(/^Expert chart · line/, { timeout: 45_000 });
  await page.getByRole("link", { name: "Heuristics", exact: true }).click();
  const print = page.getByRole("region", { name: "Take your strategy with you" });
  await expect(print.getByRole("radio", { name: "Expert" })).toHaveAttribute("aria-checked", "true");
  await expect(print).toContainText(/Your chart everywhere in the app: \d+ lines\./, { timeout: 45_000 });
  await print.getByRole("radio", { name: "Intermediate" }).click();

  // Back to the chart with progress in one tap.
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Intermediate", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Switch to Beginner" }).click({ timeout: 60_000 });
  await expect(panel.getByRole("button", { name: "Beginner", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("button", { name: "Beginner", exact: true })).toBeFocused(); // the button pressed is gone
  await expect(progress).toContainText("1 of 15 learned");
  await expect(panel).not.toContainText("You also have progress");
  expect(errors).toEqual([]);
});

test("Strategy Ladder: a lesson before each new line, read once, and a hand's line only after its answer", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  const panel = page.getByRole("region", { name: "Climb a strategy chart" });
  await panel.getByRole("button", { name: "Start ladder" }).click({ timeout: 60_000 }); // the first visit builds the table's training data in the engine
  const note = page.getByRole("region", { name: "Training plan" }), one = lessonFor(page, 1), two = lessonFor(page, 2);
  const deal = page.getByRole("button", { name: "Deal hand", exact: true }), check = page.getByRole("button", { name: "Check answer", exact: true });
  const again = note.getByRole("button", { name: "Show the lesson again" }), learn = page.getByRole("button", { name: "Learn line 2" });
  const ladder = async () => (await openSession(page)).training!.ladder!;

  // The lesson comes first, in the chart's words, with an example and what it beats. There's nothing to deal or hold.
  await expect(one).toContainText("Royal Flush, else Straight Flush, else 4 to a Royal Flush", { timeout: 60_000 });
  await expect(one).toContainText("Line 1, 4 to a Royal Flush, comes before line 2, Flush (5♣ J♣ Q♣ K♣ A♣). This hand has both.");
  await expect(one.getByRole("img", { name: "Example hand: 5 of clubs, J of clubs, Q of clubs, K of clubs, A of clubs. The chart holds J of clubs, Q of clubs, K of clubs, A of clubs." })).toBeVisible();
  await expect(deal).toHaveCount(0);
  // The keyboard can't deal through it, and it's still there after a pause and a reload.
  await expect(one.getByRole("button", { name: "Practice line 1" })).toBeEnabled();
  for (const key of ["Enter", "Space", "1"]) await page.keyboard.press(key);
  await expect(one).toBeVisible();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByText("Session paused.")).toBeVisible();
  await expect(one).toHaveCount(0);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(one).toBeVisible();
  await page.reload();
  await expect(one.getByRole("img")).toBeVisible({ timeout: 60_000 });
  const before = await openSession(page);
  expect(before.state.handId).toBeNull();
  expect(before.training!.ladder).toMatchObject({ step: 1, streak: 0, taught: 0 });
  // Its button deals the line's first hand. A double tap doesn't hold a card or answer as well, even with either under the
  // finger the moment it appears; then the keyboard is on Check answer.
  await page.evaluate(() => new MutationObserver((_, observer) => {
    const check = document.querySelector<HTMLElement>("[data-play-action='submit']");
    if (check) {
      observer.disconnect(); document.querySelector<HTMLElement>("[data-play-card]")!.click(); check.click();
      for (const key of ["2", "Enter"]) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    }
  }).observe(document.body, { childList: true, subtree: true }));
  await one.getByRole("button", { name: "Practice line 1" }).dblclick();
  await expect(check).toBeFocused();
  const read = await openSession(page), state = await readPlayState(page);
  expect(read.state).toMatchObject({ phase: "holding", heldMask: 0 });
  expect(read.summary).toEqual(before.summary);
  expect(read.training!.ladder).toEqual({ ...before.training!.ladder, taught: 1, fresh: 2, pending: 0 });
  expect(state.decisions.filter(row => row.sessionId === read.id)).toEqual([]);

  // Every hand of step 1 is for its line, and says so without naming the hold, also after a reload.
  const hidden = async () => {
    await expect(note).toContainText("This hand is for your new line.");
    await expect(page.locator(".play-instruction")).toContainText("This hand is for line 1, your new line.");
    await expect(note).not.toContainText(/This hand: |Royal|\(new\)|\(review\)/);
    await expect(again).toBeDisabled();
  };
  await hidden();
  await page.reload();
  await expect(check).toBeEnabled();
  await hidden();
  await page.keyboard.press("Enter"); // holding nothing: a miss
  await expect(note).toContainText("This hand: line 1 (new).");
  await expect(page.getByRole("heading", { name: "A different hold was stronger" })).toBeVisible();
  await page.reload();
  await expect(note).toContainText("This hand: line 1 (new).");
  await expect(note).not.toContainText("Royal");

  // The lesson again, on request: it leads back to the same hand, and only makes sure the next hands are for its line.
  const answered = await openSession(page);
  await again.click();
  await expect(one.getByRole("img")).toBeVisible();
  await expect(deal).toHaveCount(0);
  await one.getByRole("button", { name: "Got it" }).click();
  await expect(page.getByRole("heading", { name: "A different hold was stronger" })).toBeVisible();
  await expect(deal).toBeEnabled();
  await expect(async () => expect((await openSession(page)).training!.ladder).toEqual({ ...answered.training!.ladder!, fresh: 2 })).toPass();
  expect({ ...await openSession(page), updatedAt: 0, training: null }).toEqual({ ...answered, updatedAt: 0, training: null });

  // Four right in a row unlock line 2: the last hand's result stays, then its lesson, by keyboard too.
  for (let hand = 0; hand < 4; hand++) await drillHand(page, true, hand < 3 ? "Deal hand" : "Learn line 2");
  await expect(note).toContainText("This hand: line 1 (new).");
  await expect(note).toContainText("Line 1 learned. Next: line 2.");
  await expect(note).toContainText("1 of 15 learned.");
  await expect(note).not.toContainText("in a row");
  await expect(page.getByRole("heading", { name: "Optimal hold" })).toBeVisible();
  const unlocked = await openSession(page);
  await page.reload();
  await expect(learn).toBeEnabled();
  await learn.focus();
  await holdKey(page, "Enter", () => expect(two.getByRole("img")).toBeVisible({ timeout: 60_000 }));
  await expect(two.getByRole("heading")).toBeFocused();
  await expect(two.getByRole("button", { name: "Practice line 2" })).toBeEnabled();
  await page.keyboard.press("Enter"); // a second press doesn't skip a lesson not seen yet
  await expect(two).toBeVisible();
  await expect(two).toContainText(/Four of a kind, else Full House, .*, else 4 to an Inside Straight Flush/);
  expect((await openSession(page)).state).toEqual(unlocked.state);
  // Held down, Enter still only deals the first hand: the key repeats on Check answer, which has the focus by then.
  await two.getByRole("button", { name: "Practice line 2" }).focus();
  await holdKey(page, "Enter", () => expect(check).toBeFocused());
  await expect(check).toBeEnabled();
  await expect(page.locator(".play-instruction")).toContainText("This hand is for line 2, your new line.");
  await expect(note).toContainText("Line 2 of 15");
  expect((await openSession(page)).state).toMatchObject({ phase: "holding", heldMask: 0 });
  expect((await openSession(page)).summary).toEqual(unlocked.summary);
  expect(await ladder()).toMatchObject({ step: 2, taught: 2, streak: 0 });

  // Read is read: a new session on the same ladder goes straight to the hands. Starting over teaches line 1 again.
  await page.getByRole("button", { name: "Close session" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session" }).click();
  await expect(page.locator(".session-report")).toBeVisible();
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await panel.getByRole("button", { name: "Continue ladder" }).click({ timeout: 60_000 });
  await expect(note).toContainText("Line 2 of 15: Four of a kind", { timeout: 60_000 });
  await expect(deal).toBeEnabled();
  await expect(two).toHaveCount(0);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await panel.getByRole("button", { name: "Start over" }).click();
  await expect(one).toBeVisible();
  // It never keeps anyone in: the session closes from it.
  await page.getByRole("button", { name: "Close session" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session" }).click();
  await expect(page.locator(".session-report")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Strategy Ladder: the first hands after a lesson are for its line, then it says lines are mixed; the cards are in view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await page.getByRole("region", { name: "Climb a strategy chart" }).getByRole("button", { name: "Start ladder" }).click({ timeout: 60_000 });
  await expect(lessonFor(page, 1)).toBeVisible({ timeout: 60_000 });
  // At line 3, with its lesson still to read and every random number asking for a review of an earlier line.
  await page.evaluate(async () => {
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const session = (await db.records("sessions").toArray()).find(row => row.status !== "closed" && row.training)!;
    await db.records("sessions").put({ ...session, training: { ...session.training!, ladder: { ...session.training!.ladder!, step: 3, taught: 2 } } });
    const random = Math.random;
    Math.random = () => 0.9 + random() / 10; // never one number twice: calls to the worker are told apart by it
  });
  const table = page.locator(".hand-zone .hand-cards"), deal = page.locator("[data-play-action='deal']"), check = page.getByRole("button", { name: "Check answer", exact: true });
  const note = page.getByRole("region", { name: "Training plan" }), says = page.locator(".play-instruction");
  /** All five cards between the header and the bottom of the screen, with no scrolling by the test first. */
  const inView = () => expect(async () => expect(await table.evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.top >= document.querySelector(".app-header")!.getBoundingClientRect().bottom && box.bottom <= innerHeight;
  })).toBe(true)).toPass({ timeout: 5000 });
  /** Upright on an ordinary phone, the button to answer with too. */
  const answerInView = async () => expect(await check.evaluate(node => node.getBoundingClientRect().bottom - innerHeight)).toBeLessThanOrEqual(0);
  const press = (button: typeof deal) => button.evaluate((node: HTMLElement) => node.click()); // a click would scroll to it
  const read = async (name: string, next: typeof deal) => {
    await expect(lessonFor(page, 3).getByRole("img")).toBeVisible({ timeout: 60_000 });
    await lessonFor(page, 3).getByRole("button", { name }).click();
    await expect(next).toBeEnabled();
    await inView();
  };
  const hand = async (text: string, line: string, dealt = false) => {
    if (!dealt) await press(deal);
    await expect(check).toBeEnabled();
    await expect(says).toContainText(text);
    await inView();
    await press(check); // holding nothing: a miss, which doesn't climb
    await expect(note).toContainText(line);
    await expect(deal).toBeEnabled();
  };
  const isNew = ["This hand is for line 3, your new line.", "This hand: line 3 (new)."] as const, mixed = ["Mixed practice: lines 1 to 3.", "This hand: line 2 (review)."] as const;
  await read("Practice line 3", check);
  await answerInView();
  await hand(...isNew, true); await hand(...isNew); await hand(...mixed);
  // Read again, it leads back to the last hand and is followed by its own hands again; on the narrowest phone and with the
  // phone sideways too. So does a lesson after a hand, which deals.
  for (const size of [{ width: 844, height: 390 }, { width: 667, height: 320 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(size);
    await note.getByRole("button", { name: "Show the lesson again" }).click();
    await read("Got it", deal);
    await hand(...isNew); await hand(...isNew); await hand(...mixed);
    await page.evaluate(async () => {
      const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
      const session = (await db.records("sessions").toArray()).find(row => row.status !== "closed" && row.training)!;
      await db.records("sessions").put({ ...session, training: { ...session.training!, ladder: { ...session.training!.ladder!, taught: 2 } } });
    });
    await page.getByRole("button", { name: "Learn line 3" }).click();
    await read("Practice line 3", check);
    await hand(...isNew, true); await hand(...isNew); await hand(...mixed);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
  }
});

test("Strategy Ladder: a learned line leads through the next lesson straight to its first hand, not back to the finished one", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await page.getByRole("region", { name: "Climb a strategy chart" }).getByRole("button", { name: "Start ladder" }).click({ timeout: 60_000 });
  await expect(lessonFor(page, 1)).toBeVisible({ timeout: 60_000 });
  const save = (change: object) => page.evaluate(async change => {
    const { db } = await import("/src/data/db.ts" as string) as typeof import("../src/data/db");
    const session = (await db.records("sessions").toArray()).find(row => row.status !== "closed" && row.training)!;
    await db.records("sessions").put({ ...session, training: { ...session.training!, ladder: { ...session.training!.ladder!, ...change } } });
  }, change);
  /** What the table showed since the last call: the stamp, a finished hand's Deal hand. */
  const seen = () => page.evaluate(() => { const past = (window as unknown as { seen: Set<string> }).seen, all = [...past]; past.clear(); return all; });
  await page.evaluate(() => {
    const past = (window as unknown as { seen: Set<string> }).seen = new Set<string>();
    new MutationObserver(() => {
      if (document.querySelector(".optimal-stamp")) past.add("stamp");
      if (document.querySelector("[data-play-action='deal']")) past.add("deal");
    }).observe(document.body, { childList: true, subtree: true });
  });
  /** The next deal fails, as when the engine stops. */
  const breakDeal = () => page.evaluate(async () => {
    const { playService } = await import("/src/services/play.ts" as string) as typeof import("../src/services/play");
    const deal = playService.deal;
    playService.deal = () => { playService.deal = deal; return Promise.reject(new Error("The local engine stopped.")); };
  });
  const note = page.getByRole("region", { name: "Training plan" }), deal = page.getByRole("button", { name: "Deal hand", exact: true });
  const nine = lessonFor(page, 9), ten = lessonFor(page, 10), problem = page.getByRole("alert").filter({ hasText: "The local engine stopped." });

  // One right answer from the end of line 8: the stamp shows once, and the note says what was learned and what's next.
  await save({ step: 8, taught: 8, streak: 3, fresh: 2 });
  await expect(lessonFor(page, 1)).toHaveCount(0);
  await seen();
  await drillHand(page, true, "Learn line 9");
  expect(await seen()).toContain("stamp");
  await expect(note).toContainText("Line 8 learned. Next: line 9.");
  await expect(note).toContainText("8 of 15 learned.This hand: line 8 (new).");
  for (const width of [390, 375, 320]) {
    await page.setViewportSize({ width, height: 664 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 390, height: 664 });
  const finished = await openSession(page);
  await page.getByRole("button", { name: "Learn line 9" }).click();
  await expect(nine.getByRole("img")).toBeVisible();
  await seen();
  await readLesson(page, 9);
  expect(await seen()).toEqual([]);
  await expect(page.locator(".play-instruction")).toContainText("This hand is for line 9, your new line.");
  await expect(note).toContainText("Line 9 of 15");
  await expect(note).toContainText("0 of 4 right in a row on this line · 8 of 15 learned.");
  const first = await openSession(page);
  expect(first.state.handId).not.toBe(finished.state.handId);
  expect(first.summary).toEqual(finished.summary);
  expect(first.training!.ladder).toMatchObject({ step: 9, taught: 9, streak: 0, fresh: 2 });

  // After a hand of the line, its lesson leads back to that hand, without the stamp again.
  await answerHand(page, true);
  await note.getByRole("button", { name: "Show the lesson again" }).click();
  await seen();
  await nine.getByRole("button", { name: "Got it" }).click();
  await expect(page.getByRole("heading", { name: "Optimal hold" })).toBeVisible();
  await expect(deal).toBeEnabled();
  expect(await seen()).toEqual(["deal"]);

  // A deal that fails says so on the table; the lesson was read, and Deal hand or a retry goes on.
  await save({ streak: 3 });
  await drillHand(page, true, "Learn line 10");
  await page.getByRole("button", { name: "Learn line 10" }).click();
  await expect(ten.getByRole("img")).toBeVisible();
  await breakDeal();
  await ten.getByRole("button", { name: "Practice line 10" }).click();
  await expect(problem).toBeVisible();
  await expect(ten).toHaveCount(0);
  await expect(deal).toBeEnabled();
  expect((await openSession(page)).training!.ladder).toMatchObject({ step: 10, taught: 10, pending: null });
  await problem.getByRole("button", { name: "Retry this action" }).click();
  await expect(page.locator(".play-instruction")).toContainText("This hand is for line 10, your new line.");
  await expect(problem).toHaveCount(0);
});

test("Strategy Ladder: one saved before lessons, in the middle of a line, goes on without one", async ({ page }) => {
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  await page.getByRole("region", { name: "Climb a strategy chart" }).getByRole("button", { name: "Start ladder" }).click({ timeout: 60_000 });
  await expect(lessonFor(page, 1).getByRole("img")).toBeVisible({ timeout: 60_000 });
  const { id } = await openSession(page);
  // The record as the app saved it before: line 9 with two right in a row, and nothing about lessons.
  await page.evaluate(async id => {
    const request = indexedDB.open("perfect-draw");
    const database = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const store = database.transaction("sessions", "readwrite").objectStore("sessions"), get = store.get(id);
    await new Promise<void>((resolve, reject) => {
      get.onsuccess = () => {
        const session = get.result; const { taught: _taught, answered: _answered, ...old } = session.training.ladder;
        session.training.ladder = { ...old, step: 9, streak: 2 };
        store.put(session).onsuccess = () => resolve();
      };
      get.onerror = () => reject(get.error);
    });
    database.close();
  }, id);
  await page.reload();
  const note = page.getByRole("region", { name: "Training plan" }), nine = lessonFor(page, 9);
  await expect(note).toContainText("2 of 4 right in a row on this line · 8 of 15 learned.", { timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeEnabled();
  await expect(nine).toHaveCount(0);
  // It can still be opened. A long line shows its first holds; the rest are a tap away. It fits the narrowest phone.
  await page.setViewportSize({ width: 320, height: 568 });
  await note.getByRole("button", { name: "Show the lesson again" }).click();
  const rule = nine.locator(".lesson-rule"); // the closed list of what each hold is worth names them all
  await expect(rule).toContainText("2 to a Royal Flush (Queen–Jack), else ", { timeout: 60_000 });
  await expect(rule).not.toContainText("Ace–Queen");
  await nine.getByRole("button", { name: "Show all 6 holds" }).click();
  await expect(rule).toContainText("Ace–Queen");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await nine.getByRole("button", { name: "Got it" }).click();
  await drillHand(page, true);
  await expect(note).toContainText(/This hand: line \d \((new|review)\)\./);
  expect((await openSession(page)).training!.ladder).toMatchObject({ step: 9, pending: null });
});

test("Strategy Ladder: a lesson that can't load isn't counted as read, and one open in another tab makes way for a hand", async ({ page }) => {
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  // The engine stops while it's asked for the lesson, until the page is loaded again.
  await page.evaluate(async () => {
    const load = <T>(path: string) => import(path) as Promise<T>;
    const { trainingService } = await load<typeof import("../src/services/training")>("/src/services/training.ts");
    trainingService.ladderExample = () => Promise.reject(new Error("The local engine stopped."));
  });
  await page.getByRole("region", { name: "Climb a strategy chart" }).getByRole("button", { name: "Start ladder" }).click({ timeout: 60_000 });
  const one = lessonFor(page, 1);
  await expect(one.getByRole("alert")).toContainText("Couldn't load this lesson", { timeout: 60_000 });
  await expect(one.getByRole("button", { name: "Practice line 1" })).toHaveCount(0);
  await one.getByRole("button", { name: "Go on without it" }).click();
  // It goes on to a hand, and the lesson can still be opened after it.
  await expect(page.getByRole("button", { name: "Check answer", exact: true })).toBeEnabled();
  expect((await openSession(page)).training!.ladder).toMatchObject({ step: 1, taught: 0, pending: 0 });
  await page.reload();
  await answerHand(page, true);
  const again = page.getByRole("region", { name: "Training plan" }).getByRole("button", { name: "Show the lesson again" });
  await again.click();
  await expect(one.getByRole("img")).toBeVisible({ timeout: 60_000 });
  await one.getByRole("button", { name: "Got it" }).click();

  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByRole("button", { name: "Show the lesson again" }).click({ timeout: 60_000 });
  await expect(lessonFor(other, 1).getByRole("img")).toBeVisible({ timeout: 60_000 });
  await drillHand(page, true);
  await expect(other.getByRole("heading", { name: "Optimal hold" })).toBeVisible();
  await expect(other.getByRole("button", { name: "Deal hand", exact: true })).toBeEnabled();
  await expect(lessonFor(other, 1)).toHaveCount(0);
  await other.close();
});

test("Strategy Ladder: what each hold is worth, and the full ladder from a lesson and between hands, never during one", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  const panel = page.getByRole("region", { name: "Climb a strategy chart" });
  // The Train page's chart has the same figures.
  await panel.getByText("The Beginner chart, line by line").click({ timeout: 60_000 }); // the first visit builds the table's training data in the engine
  await expect(panel.getByRole("listitem").nth(4)).toContainText("4 to a Flush 122% 115–128%");
  await panel.getByRole("button", { name: "Start ladder" }).click();
  await expect(lessonFor(page, 1)).toBeVisible({ timeout: 60_000 });
  const id = (await openSession(page)).id;
  const save = (change: object) => page.evaluate(async ([id, change]) => {
    const { db } = await import("/src/data/db.ts" as string), session = await db.records("sessions").get(id);
    await db.records("sessions").put({ ...session, training: { ...session.training, ladder: { ...session.training.ladder, ...change } } });
  }, [id, change] as const);
  await save({ step: 2, taught: 1 });
  const two = lessonFor(page, 2), five = lessonFor(page, 5), dialog = page.getByRole("dialog", { name: "Beginner ladder" });
  await expect(two).toContainText("These holds are typically worth 2.4 to 25 times your bet.", { timeout: 60_000 });
  await expect(two.getByText("Full House", { exact: true })).toBeHidden();
  await two.getByText("What each hold is worth").click();
  await expect(two.getByRole("listitem")).toHaveCount(8);
  await expect(two.getByRole("listitem").nth(5)).toHaveText("4 to an Open-Ended Straight Flush 356% 353–366%");
  await save({ step: 5, taught: 4 });
  await expect(five).toContainText("Typically worth 122% of your bet. Usual range: 115% to 128%.", { timeout: 60_000 });

  // From the lesson: every line, open at this one, with its title and Close in view on every phone.
  const open = page.getByRole("button", { name: "See the full ladder" }), line = dialog.getByRole("listitem"), current = dialog.locator("[aria-current='step']");
  for (const [width, height] of [[390, 664], [375, 667], [320, 568], [844, 390], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await open.click();
    await expect(dialog).toContainText("15 lines, read from the top · 4 of 15 learned");
    await expect(line).toHaveCount(15);
    await expect(current).toHaveText("54 to a Flush 122% 115–128%Learning");
    await expect(current).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "Close dialog" })).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(box => {
      const at = (selector: string) => box.querySelector(selector)!.getBoundingClientRect();
      return at("[aria-current]").top >= at(".modal-head").bottom && box.scrollWidth === box.clientWidth && document.documentElement.scrollWidth === innerWidth;
    })).toBe(true);
    await page.keyboard.press("Enter"); // in the dialog, not the table
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
  }
  await expect(line.nth(0)).toHaveCount(0);
  await five.getByRole("button", { name: "Practice line 5" }).click();
  const check = page.getByRole("button", { name: "Check answer", exact: true });

  // Not while a hand waits for its answer, paused or not. After it, the ladder also shows that hand's line.
  await expect(check).toBeEnabled();
  await expect(open).toBeDisabled();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByText("Resume the session to continue this hand.")).toBeVisible();
  await expect(open).toBeDisabled();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await check.click();
  await expect(open).toBeEnabled();
  const answered = await openSession(page);
  await open.click();
  await expect(current).toContainText("Learning · This hand");
  await expect(line.nth(2)).toHaveText("3High pair (Jacks or better) 154%Learned");
  // A hand dealt in another tab closes it. Looking changed nothing.
  expect(await openSession(page)).toEqual(answered);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByRole("button", { name: "Deal hand", exact: true }).click({ timeout: 60_000 });
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeDisabled();
  await other.close();
  expect(errors).toEqual([]);
});

test("Strategy Ladder: what the chart's terms mean, closed until asked for, on every phone width", async ({ page }) => {
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  const panel = page.getByRole("region", { name: "Climb a strategy chart" });
  const summary = panel.getByText("What the terms mean", { exact: true }), terms = panel.locator(".chart-terms dt");
  await expect(summary).toBeVisible({ timeout: 60_000 }); // the first visit builds the table's training data in the engine
  await expect(terms.first()).toBeHidden();
  await panel.getByRole("button", { name: "Expert", exact: true }).click();
  await summary.click();
  await expect(terms).toHaveText(["Type 1", "Type 2", "Type 3", "Open-Ended", "Inside", "High cards", "No penalty cards"]);
  await expect(panel.getByRole("definition").first()).toHaveText(/^Count the ranks your three cards skip .+ Example: 5♥ 6♥ 7♥ skips no rank\./);
  for (const width of [390, 375, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await panel.locator(".chart-terms").evaluate(box => box.scrollWidth - box.clientWidth)).toBe(0);
  }
  // Another chart, its own terms: Beginner has no type 3 and names no penalty cards.
  await panel.getByRole("button", { name: "Beginner", exact: true }).click();
  await expect(summary).toBeVisible();
  if (!await terms.first().isVisible()) await summary.click();
  await expect(terms).toHaveText(["Type 1", "Type 2", "Open-Ended", "Inside", "High cards"]);
});

test("Pay Table Switcher: the same cards on two pay tables, then how they compare", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page);
  await page.getByRole("link", { name: "Train", exact: true }).click();
  const panel = page.getByRole("region", { name: "Same hand, different pay tables" });
  const first = panel.getByRole("checkbox").first();
  await expect(first).toBeChecked(); // one other table of the game is picked to start
  await expect(panel).toContainText(/Best hold differs on \d+(\.\d+)?% of deals\./, { timeout: 60_000 }); // the first visit builds the table's training data in the engine
  await panel.getByRole("button", { name: "Start Switcher" }).click();

  await expect(page.locator(".session-eyebrow")).toContainText("Pay Table Switcher");
  const note = page.getByRole("region", { name: "Training plan" });
  await drillHand(page, true);
  await expect(note).toContainText("table 1 of 2");
  const one = await openSession(page);
  await drillHand(page, false);
  await expect(note).toContainText("table 2 of 2");
  const two = await openSession(page);
  // The same cards, now on the other table.
  expect(two.state.analysis!.hand).toEqual(one.state.analysis!.hand);
  expect(two.state.handPaytableId).toBe(two.training!.switcher!.tables[1]);
  // Both tables at the machine's bet: the table can't change it (PR #10 review).
  expect(two.state.handCoins).toBe(one.state.handCoins);
  await expect(page.locator(".bet-controls")).toContainText("Every table at the machine's bet");
  await expect(page.getByRole("button", { name: "Bet One" })).toHaveCount(0);
  await expect(page.locator(".bet-controls").getByRole("radio", { name: "1 credit" })).toBeDisabled();
  const compare = note.getByRole("list", { name: "This hand on each table" });
  await expect(compare.getByRole("listitem")).toHaveCount(2);
  await expect(compare.getByRole("listitem").first()).toContainText("You had it");
  const decisions = (await readPlayState(page)).decisions.filter(row => row.sessionId === two.id);
  expect(new Set(decisions.map(row => row.paytableId))).toEqual(new Set(two.training!.switcher!.tables));
  // The next deal starts a new round on the machine's table.
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(note).toContainText("table 1 of 2");
  await expect(compare).toHaveCount(0);
  expect(errors).toEqual([]);
});
