import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { canonicalizeHand, evaluateHand } from "@perfect-draw/engine";
import { decisionSchema } from "@perfect-draw/shared";
import { chooseMask, createPlayTable, preparePlaySession, readPlayState } from "./play-helpers";

test("whole credits retain cents, wallets use names and warning keyboards require an explicit click or changed hold", async ({ page }) => {
  await createPlayTable(page, { amount: "12.40" });
  await expect(page.locator(".session-chip")).toContainText("49 credits + $0.15");
  await expect(page.locator(".detail").filter({ hasText: /^Wallet/ })).toContainText("Play test wallet");
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  let session = (await readPlayState(page)).sessions[0];
  await chooseMask(page, session.state.analysis!.results.find(row => row.ev < session.state.analysis!.best.ev - 1e-9)!.mask);
  await page.locator("body").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Draw anyway", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Draw anyway", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  for (const key of ["Enter", "Space"]) { // held down: the presses that repeat don't count either
    for (let repeat = 0; repeat < 4; repeat++) await page.keyboard.down(key);
    await page.keyboard.up(key);
  }
  const warned = await readPlayState(page);
  expect(warned.sessions[0].state.phase).toBe("holding");
  expect(warned.decisions).toHaveLength(1);
  expect(warned.wallets[0].balanceCents).toBe(1115);
  expect(warned.sessions[0].state).toMatchObject({ credits: 44, creditRemainderCents: 15 });
  await chooseMask(page, warned.sessions[0].state.analysis!.best.mask);
  await expect(page.getByRole("button", { name: "Draw anyway", exact: true })).toHaveCount(0);
  await page.locator("body").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  session = (await readPlayState(page)).sessions[0];
  expect(session.summary).toMatchObject({ hands: 1, errors: 1 });
  await page.evaluate(async () => {
    const modulePath = "/src/data/db.ts";
    const { db } = await import(modulePath);
    const wallet = await db.records("wallets").toCollection().first();
    await db.records("wallets").update(wallet.id, { deletedAt: Date.now() });
  });
  await expect(page.locator(".detail").filter({ hasText: /^Wallet/ })).toContainText("Deleted wallet");
});
test("Enter and Space on a side section or an explained disabled button never play the hand", async ({ page }) => {
  await createPlayTable(page);
  const cards = page.getByRole("group", { name: "Current poker hand. Select cards to hold." }).getByRole("button");
  const details = page.locator("details").filter({ hasText: "Table details" }), analysis = page.locator("details").filter({ hasText: "Optional table analysis" });
  const open = (section: typeof details) => section.evaluate(node => (node as HTMLDetailsElement).open);
  // Between hands: nothing is dealt or charged.
  await details.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => open(details)).toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(() => open(details)).toBe(false);
  expect((await readPlayState(page)).ledger.filter(row => row.type === "bet")).toHaveLength(0);
  // During a hand: nothing is drawn, and 1-5 still hold cards.
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(cards.first()).toBeEnabled();
  await details.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => open(details)).toBe(true);
  await page.keyboard.press("2");
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true");
  await analysis.locator("summary").focus();
  await page.keyboard.press("Space");
  await expect.poll(() => open(analysis)).toBe(true);
  // "Close session" is off until the hand is done; the tooltip around it takes focus to say why.
  const close = page.locator(".tooltip-anchor").filter({ has: page.getByRole("button", { name: "Close session", exact: true }) });
  await close.focus();
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await page.waitForTimeout(500); // long enough for a draw to have been saved
  const during = await readPlayState(page);
  expect(during.sessions[0].state).toMatchObject({ phase: "holding", heldMask: 0b00010, warning: null });
  expect(during.decisions).toHaveLength(0);
  expect(during.ledger.filter(row => row.type === "bet")).toHaveLength(1);
  // Away from it, Enter plays again.
  await chooseMask(page, during.sessions[0].state.analysis!.best.mask);
  await page.locator("body").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  expect((await readPlayState(page)).decisions).toHaveLength(1);
});

test("ten real Free Play hands preserve exact state, keyboard holds and multi-line accounting", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await createPlayTable(page, { lines: 3 });
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: "Show after draw", exact: true }).click();
  await expect(page.getByRole("button", { name: "Show after draw", exact: true })).toHaveAttribute("aria-pressed", "true");
  for (let index = 0; index < 10; index++) {
    await page.getByRole("heading", { name: "Play test table", exact: true }).click();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
    const cards = page.getByRole("group", { name: "Current poker hand. Select cards to hold." }).getByRole("button");
    await page.keyboard.press("1");
    await expect(cards.nth(0)).toHaveAttribute("aria-pressed", "true");
    if (index % 3 === 0) {
      await page.keyboard.press("5");
      await expect(cards.nth(4)).toHaveAttribute("aria-pressed", "true");
    }
    let before = (await readPlayState(page)).sessions.find(row => row.mode === "free_play")!;
    if (index === 2) {
      await expect(page.getByRole("button", { name: "Close session", exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
      const restored = (await readPlayState(page)).sessions.find(row => row.id === before.id)!;
      expect(restored.state.drawDecks).toEqual(before.state.drawDecks);
      expect(restored.state.hand).toEqual(before.state.hand);
      expect(restored.state.heldMask).toBe(before.state.heldMask);
      await page.getByRole("button", { name: "Resume", exact: true }).click();
      await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Machines", exact: true }).click();
      await preparePlaySession(page, "drill");
      await page.keyboard.press("Control+1");
      await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeVisible();
      before = (await readPlayState(page)).sessions.find(row => row.id === before.id)!;
      expect(before.state.heldMask).toBe(1);
    }
    await cards.nth(0).focus();
    await page.keyboard.press("Space"); // Must draw, not trigger the focused card's native click.
    await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
    const audit = await readPlayState(page);
    const session = audit.sessions.find(row => row.id === before.id)!;
    expect(session.summary.hands).toBe(index + 1);
    expect(session.state.outcome?.lines).toHaveLength(3);
    const row = audit.decisions.find(row => row.handId === before.state.handId)!;
    expect(decisionSchema.safeParse(row).success).toBe(true);
    const analysis = before.state.analysis!;
    const chosen = analysis.results.find(result => result.mask === before.state.heldMask)!;
    expect(row).toMatchObject({
      sessionId: session.id, paytableId: session.machineSnapshot.paytableId,
      variantKind: "standard", variantState: {},
      canonicalHandId: canonicalizeHand(analysis.hand).id, dealtCards: analysis.hand, chosenMask: before.state.heldMask,
      bestMask: analysis.best.mask, chosenEv: chosen.ev, bestEv: analysis.best.ev,
      chosenLabel: chosen.label, bestLabel: analysis.best.label, gapToSecond: analysis.gapToSecond,
      handIndexInSession: index + 1, isCorrection: false, coins: 5, lines: 3, denominationCents: 25,
    });
    expect(row.evLoss).toBeCloseTo(analysis.best.ev - chosen.ev, 9);
    expect(row.decisionMs).toBeGreaterThanOrEqual(0);
    expect(row.msSinceSessionStart).toBeGreaterThanOrEqual(row.decisionMs);
    if (index === 0) expect(row.priorOutcome).toBeNull();
    else expect(row.priorOutcome).toBeTruthy();
  }
  const audit = await readPlayState(page);
  const session = audit.sessions.find(row => row.mode === "free_play")!;
  expect(audit.decisions).toHaveLength(10);
  expect(audit.ledger.filter(row => row.type === "bet")).toHaveLength(10);
  expect(session.summary.coinInCents).toBe(3750);
  const won = audit.ledger.filter(row => row.type === "win").reduce((sum, row) => sum + row.amountCents, 0);
  expect(audit.wallets[0].balanceCents).toBe(10000 - 3750 + won);
  expect(session.summary.netCents).toBe(won - 3750);
  await page.reload();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  expect((await readPlayState(page)).sessions.find(row => row.id === session.id)!.state).toEqual(session.state);
  await page.screenshot({ path: "../../generated-artifacts/screenshots/free-play.jpg" });
  expect(errors).toEqual([]);
});

test("warnings survive reload, corrections keep the mistake, and silent play reports only on close", async ({ page }) => {
  await createPlayTable(page);
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  let session = (await readPlayState(page)).sessions[0];
  let analysis = session.state.analysis!;
  const wrong = analysis.results.find(result => result.ev < analysis.best.ev - 1e-9)!.mask;
  await chooseMask(page, wrong);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(page.getByRole("heading", { name: "A different hold was stronger", exact: true })).toBeVisible();
  expect((await readPlayState(page)).decisions).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "A different hold was stronger", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use best hold", exact: true }).click();
  await expect(page.getByRole("heading", { name: "A different hold was stronger", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Optimal hold", exact: true })).toBeVisible();
  const corrected = await readPlayState(page);
  expect(corrected.decisions).toHaveLength(2);
  expect(corrected.sessions[0].summary.errors).toBe(1);
  expect(corrected.decisions.filter(row => row.isCorrection)).toHaveLength(1);
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: "Silent report", exact: true }).click();
  await expect(page.getByRole("button", { name: "Silent report", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Optimal hold", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape"); // the settings cover the Deal button
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  session = (await readPlayState(page)).sessions[0]; analysis = session.state.analysis!;
  await chooseMask(page, analysis.results.find(result => result.ev < analysis.best.ev - 1e-9)!.mask);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "A different hold was stronger", exact: true })).toHaveCount(0);
  await expect(page.locator(".hold-options")).toHaveCount(0);
  await expect(page.getByText("Decision errors", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Close session", exact: true }).click();
  const closeDialog = page.getByRole("dialog");
  await expect(closeDialog.getByRole("heading", { name: "Close this session?", exact: true })).toBeVisible();
  await expect(closeDialog.getByText("Hands", { exact: true })).toBeVisible();
  await closeDialog.getByRole("button", { name: "Close session", exact: true }).click();
  await expect(page.getByRole("heading", { name: "How this session went", exact: true })).toBeVisible();
  const final = await readPlayState(page);
  expect(final.sessions[0].summary).toMatchObject({ hands: 2, errors: 2 });
  expect(final.sessions[0].summary.evLost).toBeGreaterThan(0);
  expect(final.decisions).toHaveLength(3);
  // The report takes the table's place; the correction is not a second miss.
  const report = page.getByRole("region", { name: "Session report" });
  await expect(page.locator(".play-table")).toHaveCount(0);
  await expect(report.locator(".report-headline")).toContainText(/^2 hands2 misses \(100\.0%\)Mistakes cost [\d.]+% of your bets \(\$[\d.]+\)Net −?-?\$[\d.]+$/);
  await expect(report.locator(".report-miss")).toHaveCount(2);
});

// A closed session is a report, not the last hand: it leads with the results, lists the misses costliest first and
// offers what to do next (a focused drill on the costliest kind of miss, the same machine again, the machines).
test("a closed session shows its report in the table's place, with its misses and next steps", async ({ page }) => {
  await createPlayTable(page, { amount: "500" });
  const deal = page.getByRole("button", { name: "Deal hand", exact: true });
  const draw = page.getByRole("button", { name: "Draw", exact: true });
  for (let hand = 0; hand < 7; hand++) {
    await deal.click();
    await expect(draw).toBeEnabled();
    const analysis = (await readPlayState(page)).sessions[0].state.analysis!;
    const worse = hand === 3 ? null : analysis.results.find(result => result.ev < analysis.best.ev - 1e-9);
    await chooseMask(page, worse ? worse.mask : analysis.best.mask);
    await draw.click();
    if (worse) await page.getByRole("button", { name: "Draw anyway", exact: true }).click();
    await expect(deal).toBeVisible();
  }
  await page.getByRole("button", { name: "Close session", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close session", exact: true }).click();

  const report = page.getByRole("region", { name: "Session report" });
  await expect(report.getByRole("heading", { name: "How this session went", exact: true })).toBeVisible();
  // No table, last hand or duplicate "This session" figures.
  await expect(page.locator(".play-table, .session-stats")).toHaveCount(0);
  await expect(report.locator(".report-headline")).toContainText(/^7 hands6 misses \(85\.7%\)Mistakes cost [\d.]+% of your bets/);

  const { decisions } = await readPlayState(page);
  const misses = decisions.filter(row => !row.isCorrection && row.evLoss > 1e-9).sort((a, b) => b.evLoss - a.evLoss);
  expect(misses).toHaveLength(6);
  const rows = report.locator(".report-miss");
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText(`Hand ${String(misses[0].handIndexInSession).padStart(3, "0")}`);
  await expect(rows.first().getByRole("img", { name: /^Your hold: / })).toBeVisible();
  await expect(rows.first().getByRole("img", { name: /^Best hold: / })).toBeVisible();
  await expect(rows.first().getByRole("link", { name: "Open in analyzer" })).toHaveAttribute("href", /#\/analyze\?hand=/);
  await report.getByRole("button", { name: "Show all 6 misses" }).click();
  await expect(rows).toHaveCount(6);

  // On a phone the report fits the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1280, height: 900 });

  // The drill targets the best hold whose misses cost the most in all.
  const totals = new Map<string, number>();
  for (const miss of misses) totals.set(miss.bestLabel, (totals.get(miss.bestLabel) ?? 0) + miss.evLoss * miss.lines);
  const target = [...totals].sort((a, b) => b[1] - a[1])[0][0];
  await expect(report.getByRole("button", { name: "Play this machine again" })).toBeVisible();
  await expect(report.getByRole("button", { name: "Back to machines" })).toBeVisible();
  await report.getByRole("button", { name: /^Drill: / }).click();
  await expect(page.getByRole("region", { name: "Focused Rapid Drill" })).toBeVisible();
  const drill = (await readPlayState(page)).sessions.find(row => row.status !== "closed")!;
  expect(drill.mode).toBe("drill");
  expect(drill.trainingFocus?.label).toBe(target);
});

test("a draw that pays nothing says so, and Deal and Draw look different", async ({ page }) => {
  await createPlayTable(page, { amount: "500" });
  const deal = page.getByRole("button", { name: "Deal hand", exact: true });
  const draw = page.getByRole("button", { name: "Draw", exact: true });
  const noWin = page.locator(".play-topline .hand-result.is-no-win");
  // Play the best hold until a hand pays nothing (about half of them do).
  for (let hand = 0; hand < 20 && !(await noWin.count()); hand++) {
    await deal.click();
    await expect(draw).toBeEnabled();
    await chooseMask(page, (await readPlayState(page)).sessions[0].state.analysis!.best.mask);
    // Gold and square-cornered to deal; blue and pill-shaped while a hand is in progress.
    await expect(draw).toHaveClass(/\bdraw\b/);
    await expect(deal).toHaveCount(0);
    await draw.click();
    await expect(deal).toBeVisible();
    await expect(deal).toHaveClass(/\bgold\b/);
    const paid = (await readPlayState(page)).sessions[0].state.outcome!.totalPayoutCoins;
    // A win: the top line names the hand and what it paid, in place of the hand number.
    if (paid > 0) await expect(page.locator(".play-topline .hand-result.is-win")).toContainText(`+${paid.toLocaleString("en-US")}`);
  }
  // The top line has the result; nothing flashes over the cards.
  await expect(page.locator(".hand-banner")).toHaveCount(0);
  const result = page.locator(".play-topline .hand-result");
  await expect(result).toHaveAttribute("role", "status");
  await expect(result).toHaveClass(/\bis-no-win\b/);
  await expect(result.locator(".hand-result-name")).toHaveText("No win ·");
  await expect(result.locator(".hand-result-credits")).toHaveText("−5");
  await expect(result.locator(".hand-result-dollars")).toHaveText("\u200b(−$1.25)");
  await expect(page.locator(".play-topline .hand-counter")).toHaveCount(0);
  await expect(page.locator(".hand-zone")).toHaveClass(/\bis-no-win\b/);
  const winMeter = page.getByLabel("Credit meter").locator(".meter").nth(1);
  await expect(winMeter).toHaveClass(/\bis-no-win\b/);
  await expect(winMeter).toContainText("0");
  await expect(winMeter).toContainText("No win");
  // Dealing again clears it.
  await deal.click();
  await expect(draw).toBeEnabled();
  await expect(noWin).toHaveCount(0);
  await expect(result).toHaveCount(0);
  await expect(page.locator(".play-topline .hand-counter")).toHaveText(/^Hand \d{3}$/);
  await expect(winMeter).toContainText("—");
});

// Tagged @timing: runs on its own after the suite (see playwright.config.ts), since it measures responsiveness.
test("mobile Rapid Drill saves immediate keyboard feedback without wallet movements", { tag: "@timing" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createPlayTable(page, { mode: "drill", amount: "0" });
  const latencies: number[] = [];
  for (let index = 0; index < 3; index++) {
    await page.getByRole("button", { name: "Deal hand", exact: true }).click();
    await expect(page.getByRole("button", { name: "Check answer", exact: true })).toBeEnabled();
    const session = (await readPlayState(page)).sessions[0];
    await chooseMask(page, session.state.analysis!.best.mask);
    const latency = await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const started = performance.now();
      const timeout = setTimeout(() => { observer.disconnect(); reject(new Error("Drill feedback never appeared")); }, 2000);
      const observer = new MutationObserver(() => {
        if ([...document.querySelectorAll("h3")].some(node => node.textContent === "Optimal hold")) {
          clearTimeout(timeout); observer.disconnect(); resolve(performance.now() - started);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    }));
    latencies.push(latency);
    await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();
  }
  console.info(`Rapid Drill persisted-feedback timings: ${latencies.map(ms => ms.toFixed(1)).join(", ")} ms`);
  expect([...latencies].sort((a, b) => a - b)[1]).toBeLessThan(50);
  const audit = await readPlayState(page);
  expect(audit.decisions).toHaveLength(3);
  expect(audit.sessions[0].summary).toMatchObject({ hands: 3, errors: 0, coinInCents: 0, netCents: 0 });
  expect(audit.wallets[0].balanceCents).toBe(0);
  expect(audit.ledger).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: "../../generated-artifacts/screenshots/rapid-drill-mobile.jpg" });
});

test("a dealt hand that already pays lights its pay table row, holds nothing, and the machine can turn it off", async ({ page }) => {
  await createPlayTable(page, { amount: "1000" });
  const deal = page.getByRole("button", { name: "Deal hand", exact: true });
  const draw = page.getByRole("button", { name: "Draw", exact: true });
  const dealtRow = page.locator(".paytable tr.is-dealt");
  const rowNames: Record<string, string> = { JACKS_OR_BETTER: "Jacks or Better", TWO_PAIR: "Two Pair", THREE_KIND: "3 of a Kind", STRAIGHT: "Straight", FLUSH: "Flush", FULL_HOUSE: "Full House", FOUR_KIND: "4 of a Kind", STRAIGHT_FLUSH: "Straight Flush", ROYAL_FLUSH: "Royal Flush" };
  /** Deal one hand, check the pay table against the dealt hand's rank, then draw the best hold. Returns that rank. */
  const playOne = async (lit: boolean) => {
    await deal.click();
    await expect(draw).toBeEnabled();
    const state = (await readPlayState(page)).sessions.find(row => row.status !== "closed")!.state;
    const rank = evaluateHand(state.hand!, "jacks_or_better");
    if (rank !== "NOTHING" && lit) {
      await expect(dealtRow).toHaveCount(1);
      await expect(dealtRow.locator("th")).toContainText(rowNames[rank]);
      expect(state.heldMask).toBe(0); // lit, never held for you
      await expect(page.getByRole("group", { name: "Current poker hand. Select cards to hold." }).getByRole("button", { pressed: true })).toHaveCount(0);
    } else await expect(dealtRow).toHaveCount(0);
    await chooseMask(page, state.analysis!.best.mask);
    await draw.click();
    await expect(deal).toBeEnabled();
    await expect(dealtRow).toHaveCount(0); // after the draw only the paid row is lit
    // No result banner over the cards: the top line has it.
    await expect(page.locator(".play-topline .hand-result")).toBeVisible();
    await expect(page.locator(".hand-zone .hand-banner")).toHaveCount(0);
    return rank;
  };
  let paying = 0;
  for (let hand = 0; hand < 40 && paying < 1; hand++) if (await playOne(true) !== "NOTHING") paying++;
  expect(paying).toBe(1);

  // Off in the table settings: saved on the session's machine and the machine itself.
  await page.getByRole("button", { name: "Table settings" }).click();
  const toggle = page.getByRole("checkbox", { name: /Light up a winning deal/ });
  await expect(toggle).toBeChecked();
  await toggle.click(); // saved, then shown
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press("Escape");
  expect((await readPlayState(page)).sessions[0].machineSnapshot.highlightDealtWin).toBe(false);
  paying = 0;
  for (let hand = 0; hand < 40 && paying < 1; hand++) if (await playOne(false) !== "NOTHING") paying++;
  expect(paying).toBe(1);

  // The machine's settings show it off too.
  await page.getByRole("link", { name: "Machines", exact: true }).click();
  await page.getByRole("button", { name: "More actions for Play test table" }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Light up a winning deal on the pay table/ })).not.toBeChecked();
});

/** Leaves a write open on the sessions, so every save after it waits until `release`: a slow phone, without the clock. */
async function blockSaves(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("perfect-draw");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const store = open.result.transaction("sessions", "readwrite").objectStore("sessions");
      let released = false;
      Object.assign(window, { releaseSaves: () => { released = true; } });
      const spin = () => { if (released) open.result.close(); else store.count().onsuccess = () => { resolve(); spin(); }; };
      spin();
    };
  }));
  return () => page.evaluate(() => (window as unknown as { releaseSaves: () => void }).releaseSaves());
}

test("fast taps and keys all count while a save is slow, and Draw waits for them and plays what is shown, once", async ({ page }) => {
  await createPlayTable(page);
  const deal = page.getByRole("button", { name: "Deal hand", exact: true });
  const cards = page.getByRole("group", { name: "Current poker hand. Select cards to hold." }).getByRole("button");
  const pressed = () => cards.evaluateAll(list => list.map(card => card.getAttribute("aria-pressed") === "true" ? 1 : 0).join(""));
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: "Show after draw", exact: true }).click();
  await expect(page.getByRole("button", { name: "Show after draw", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await deal.click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  const handId = (await readPlayState(page)).sessions[0].state.handId!;

  const release = await blockSaves(page);
  await cards.nth(0).click();
  expect(await pressed()).toBe("10000");
  await cards.nth(1).click();
  await expect(cards.nth(1)).toBeFocused();
  await page.keyboard.press("5");
  await page.keyboard.press("3");
  await page.keyboard.press("2"); // changed their mind about the second card
  expect(await pressed()).toBe("10101");
  await expect(cards.nth(1)).toBeFocused();
  await expect(cards.nth(1)).toBeEnabled();
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await page.keyboard.press("4"); // too late: the hand is on its way
  expect(await pressed()).toBe("10101");
  await release();

  await expect(deal).toBeVisible();
  await expect(page.locator(".play-error")).toHaveCount(0);
  const played = await readPlayState(page);
  expect(played.decisions.map(row => [row.handId, row.chosenMask])).toEqual([[handId, 0b10101]]);
  expect(played.ledger.filter(row => row.type === "bet")).toHaveLength(1);
  expect(played.sessions[0].summary.hands).toBe(1);
  await page.reload();
  await expect(deal).toBeVisible();
  expect((await readPlayState(page)).sessions[0].state).toEqual(played.sessions[0].state);
});

test("a hold that can't be saved goes back, stops the draw, and can be retried", async ({ page }) => {
  await createPlayTable(page);
  const cards = page.getByRole("group", { name: "Current poker hand. Select cards to hold." }).getByRole("button");
  const pressed = () => cards.evaluateAll(list => list.map(card => card.getAttribute("aria-pressed") === "true" ? 1 : 0).join(""));
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();

  const release = await blockSaves(page);
  await page.keyboard.press("1");
  await page.keyboard.press("2");
  await page.keyboard.press("4");
  await page.keyboard.press("Space");
  expect(await pressed()).toBe("11010");
  // The first two saves fail, as on a full disk.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let failures = 2;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === "sessions" && failures-- > 0) throw new DOMException("The disk is full.", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  await release();
  await expect(page.locator(".play-error")).toContainText("The disk is full.");
  await expect.poll(pressed).toBe("00010");
  const failed = await readPlayState(page);
  expect(failed.sessions[0].state).toMatchObject({ phase: "holding", heldMask: 0b01000 });
  expect(failed.decisions).toHaveLength(0); // the hold on screen when Draw was pressed was never saved, so nothing was played

  const releaseRetry = await blockSaves(page);
  await page.getByRole("button", { name: "Retry this action", exact: true }).click();
  expect(await pressed()).toBe("11010");
  await releaseRetry();
  await expect(page.locator(".play-error")).toHaveCount(0);
  await expect.poll(async () => (await readPlayState(page)).sessions[0].state.heldMask).toBe(0b01011);
});
