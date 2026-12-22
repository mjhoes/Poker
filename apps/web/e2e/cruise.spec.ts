import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

/** A fixed evening at sea; the timer is driven by Playwright's clock instead of waiting. */
const START = new Date("2026-12-01T19:00:00");

async function planTrip(page: Page) {
  await page.clock.install({ time: START });
  await page.goto("/#/cruise");
  await page.getByRole("button", { name: "Plan a trip" }).click();
  await page.getByRole("textbox", { name: "Ship or trip name" }).fill("Wonder of the Seas");
  await page.getByLabel("Sail date").fill("2026-12-01");
  await page.getByLabel("Return date").fill("2026-12-04");
  await expect(page.getByRole("group", { name: /Casino hours by day · 24 h planned/ })).toBeVisible();
  await page.getByLabel("Wed, Dec 2 day type").selectOption("port");
  await expect(page.getByLabel("Wed, Dec 2 casino hours")).toHaveValue("2");
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.getByRole("heading", { name: "2,500 points to go." })).toBeVisible();
  // The planner shows the game's return once the engine has it (slow the first time the dev server builds the worker).
  await expect(page.getByText(/^Return 99\.54% at perfect play/)).toBeVisible({ timeout: 60_000 });
}
/**
 * Stops the page's clock, so time passes only in `fastForward`. `clock.install` leaves it running, so the seconds spent
 * clicking count as play: 2 s more than the hour turn 100.0 points an hour into 99.9. Half a minute ahead, because it can
 * only stop at a time still to come. Loading a page needs a running clock: `clock.resume()` before a reload.
 */
const holdClock = async (page: Page) => page.clock.pauseAt(await page.evaluate(() => Date.now()) + 30_000);
async function startSession(page: Page) {
  await page.getByRole("button", { name: "Start casino session" }).click();
  const dialog = page.getByRole("dialog", { name: "Start a casino session" });
  await dialog.getByLabel("Game", { exact: true }).selectOption({ label: "9/6 Jacks or Better" });
  await dialog.getByLabel("Denomination", { exact: true }).fill("0.25");
  await dialog.getByLabel("Cash in").fill("300");
  await dialog.getByLabel("Points on the machine now").fill("1,200");
  await dialog.getByRole("button", { name: "Start timer" }).click();
  await expect(page.getByRole("timer")).toHaveText("0:00:00");
}

test("a casino session: timed from timestamps through a pause and a reload, then coin-in and cost from two point readings", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await planTrip(page);
  await holdClock(page);
  await startSession(page);
  const live = page.getByRole("region", { name: "Casino session" });
  await expect(live).toContainText("9/6 Jacks or Better · 25¢ × 5 = $1.25 a hand");

  await page.clock.fastForward(30 * 60_000);
  await expect(page.getByRole("timer")).toHaveText("0:30:00");
  await live.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("radio", { name: "Hand pay" }).click();
  await page.getByLabel("Hand pay amount").fill("1250");
  await page.getByRole("dialog").getByRole("button", { name: "Pause" }).click();
  await expect(live).toContainText("PAUSED");
  await expect(live).toContainText("Hand pays$1,250.00");

  // Paused time isn't play, and the session survives a reload: it is all timestamps in the database.
  await page.clock.fastForward(15 * 60_000);
  await page.clock.resume(); // the session is paused, so this isn't play
  await page.reload();
  await expect(page.getByRole("timer")).toHaveText("0:30:00");
  // Let the engine answer before the next jump: jumping the fake clock also fires its 3-minute request timeout.
  await expect(page.getByText(/^Return 99\.54% at perfect play/)).toBeVisible({ timeout: 60_000 });
  await holdClock(page);
  await page.getByRole("region", { name: "Casino session" }).getByRole("button", { name: "Resume" }).click();
  // The resume is stamped when the app handles the click: wait for it before moving the clock, or the jump counts as paused.
  await expect(live).not.toContainText("PAUSED");
  await page.clock.fastForward(30 * 60_000);
  await expect(page.getByRole("timer")).toHaveText("1:00:00");

  await live.getByRole("button", { name: "Add cash" }).click();
  await page.getByLabel("Cash amount").fill("100");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(live).toContainText("Cash in$400.00");
  await live.getByRole("button", { name: "Points now" }).click();
  await page.getByLabel("Points on the machine").fill("1250");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(live).toContainText("1,200 → 1,250 (+50)");
  await expect(live).toContainText("Coin-in so far$750.00");

  await live.getByRole("button", { name: "Cash out" }).click();
  const dialog = page.getByRole("dialog", { name: "Cash out" });
  await dialog.getByRole("textbox", { name: "Cash out amount" }).fill("1420");
  await dialog.getByLabel("Points at cash-out").fill("1300");
  await expect(dialog).toContainText("$1,500.00 from points (within $15.00)");
  await expect(dialog).toContainText("Points earned100");
  await expect(dialog).toContainText("Net result+$1,020.00");
  await dialog.getByRole("button", { name: "Cash out" }).click();
  await expect(page.getByRole("region", { name: "Casino session" })).toHaveCount(0);

  await expect(page.getByRole("heading", { name: "2,400 points to go." })).toBeVisible();
  const trip = page.getByRole("region", { name: "Cost of a point" });
  await expect(trip).toContainText("Coin-in$1,500.00");
  await expect(trip).toContainText("Net result+$1,020.00");
  await expect(trip).toContainText("Cost per point−$10.20"); // ahead: a hand pay
  await expect(trip).toContainText("Theoretical cost per point$0.07"); // $15 × (1 − 99.54%)
  await expect(trip).toContainText("Active play1 h 00 min");
  await expect(trip).toContainText("Points per hour100.0");
  await expect(trip).toContainText("1,200 hands/hr");
  const row = page.getByRole("region", { name: "What each session cost" }).getByRole("row").nth(1);
  await expect(row).toContainText("$1,500.00from points");
  expect(errors).toEqual([]);
});

test("the planner reproduces the spec's worked example and shows the luck band", async ({ page }) => {
  await planTrip(page);
  const planner = page.getByRole("region", { name: "What the target takes" });
  await planner.getByLabel("Hands per hour").fill("700");
  await planner.getByLabel("Planner game").selectOption({ label: "9/6 Jacks or Better" });
  await planner.getByLabel("Planner denomination").selectOption({ label: "25¢" });
  await planner.getByLabel("Planner coins").selectOption("5");
  await expect(planner).toContainText("Coin-in needed$37,500.00");
  await expect(planner).toContainText("Hands at $1.2530,000");
  await expect(planner).toContainText("Hours at 700 hands/hr43 h");
  await expect(planner).toContainText("Expected cost$171.04");
  await expect(planner.getByText("Behind")).toBeVisible(); // 22 hours left from tonight
  await expect(planner.getByRole("img", { name: /^Results: 10th percentile −\$[\d,]+\.\d\d, median −\$[\d,]+\.\d\d, 90th percentile \+\$[\d,]+\.\d\d$/ })).toBeVisible();

  // $1 × 5: same cost, a quarter of the hands, and bigger swings.
  const band = async () => {
    const label = await planner.getByRole("img", { name: /^Results:/ }).getAttribute("aria-label");
    const [low, , high] = [...label!.matchAll(/([−+])\$([\d,]+\.\d\d)/g)].map(match => (match[1] === "−" ? -1 : 1) * Number(match[2].replace(/,/g, "")));
    return high - low;
  };
  const quarterSpread = await band();
  await planner.getByLabel("Planner denomination").selectOption({ label: "$1" });
  await expect(planner).toContainText("Hands at $5.007,500");
  await expect(planner).toContainText("Hours at 700 hands/hr11 h"); // 10.7 h, "~11 hours" in the spec
  await expect(planner).toContainText("Expected cost$171.04");
  await expect(planner.getByText("On track")).toBeVisible();
  await expect.poll(band).toBeGreaterThan(quarterSpread * 1.5);

  // Editing the trip updates the inputs left alone; the ones changed for "what if" stay (PR #7 review).
  await page.getByRole("button", { name: "Trip actions" }).click();
  await page.getByRole("menuitem", { name: "Edit trip and days" }).click();
  await page.getByLabel("Target points", { exact: true }).fill("5000");
  await page.getByRole("button", { name: "Save trip" }).click();
  await expect(page.getByRole("heading", { name: "5,000 points to go." })).toBeVisible();
  await expect(planner.getByLabel("Planner target points")).toHaveValue("5000");
  await expect(planner.getByLabel("Hands per hour")).toHaveValue("700");
  await expect(planner).toContainText("Coin-in needed$75,000.00");
  await planner.getByRole("button", { name: "Back to the trip's figures" }).click();
  await expect(planner.getByLabel("Hands per hour")).toHaveValue("600");
  await expect(planner.getByLabel("Planner denomination")).toHaveValue("25");
});

test("rewards, program rules and CSV export", async ({ page }) => {
  await planTrip(page);
  await startSession(page);
  await page.clock.fastForward(20 * 60_000);
  await page.getByRole("region", { name: "Casino session" }).getByRole("button", { name: "Cash out" }).click();
  const dialog = page.getByRole("dialog", { name: "Cash out" });
  await dialog.getByRole("textbox", { name: "Cash out amount" }).fill("200");
  await dialog.getByLabel("Points at cash-out").fill("1300");
  await dialog.getByRole("button", { name: "Cash out" }).click();
  const lifetime = page.getByRole("region", { name: "Lifetime" });
  await expect(lifetime).toContainText("Net result−$100.00");

  await lifetime.getByRole("button", { name: "Add reward" }).click();
  await page.getByLabel("Reward", { exact: true }).fill("Free balcony cruise");
  await page.getByLabel("Cash value").fill("1500");
  await page.getByRole("button", { name: "Add reward" }).last().click();
  await expect(lifetime).toContainText("Free balcony cruise");
  await expect(lifetime).toContainText("Rewards value$1,500.00");
  await expect(lifetime).toContainText("Cost per point after rewards−$14.00"); // ($100 − $1,500) ÷ 100
  await expect(lifetime).toContainText("Return on losses+1,400%");

  const download = page.waitForEvent("download");
  await lifetime.getByRole("button", { name: "Sessions CSV" }).click();
  const csv = await readFile(await (await download).path(), "utf8");
  expect(csv.split("\r\n")[0]).toContain("Coin-in,Coin-in from,Points earned");
  expect(csv).toContain(",1500.00,points,100,");

  // Program rules recalculate history: at $10 a point the same readings mean $1,000 of coin-in.
  await page.getByRole("button", { name: "Trip actions" }).click();
  await page.getByRole("menuitem", { name: "Program rules" }).click();
  await page.getByLabel("Coin-in per point").fill("10");
  await page.getByRole("button", { name: "Save program" }).click();
  await expect(page.getByRole("region", { name: "Cost of a point" })).toContainText("Coin-in$1,000.00");
});

/** What the database holds, not what the page shows. */
const savedSessions = (page: Page) => page.evaluate(async () => {
  const { casinoService } = await import("/src/services/cruise.ts" as string) as typeof import("../src/services/cruise");
  return casinoService.list();
});
async function readPoints(page: Page, value: string) {
  await page.getByRole("region", { name: "Casino session" }).getByRole("button", { name: "Points now" }).click();
  await page.getByLabel("Points on the machine").fill(value);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("cash-out saves exactly what its preview shows, once: extra cash, a corrected start, a cleared reading", async ({ page }) => {
  await planTrip(page);
  await startSession(page);
  const live = page.getByRole("region", { name: "Casino session" }), dialog = page.getByRole("dialog", { name: "Cash out" });
  await page.clock.fastForward(60 * 60_000);
  await readPoints(page, "1250");
  await live.getByRole("button", { name: "Cash out" }).click();
  await dialog.getByLabel("Cash in").fill("400");
  await dialog.getByLabel("Cash out amount").fill("350");
  await dialog.getByLabel("Points when you started").fill("1310");
  await dialog.getByLabel("Points at cash-out").fill("1300");
  await dialog.getByRole("button", { name: "Cash out" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Points at cash-out can't be lower than when you started.");
  await expect(live).toContainText("Cash in$300.00"); // refused, so nothing was added
  await dialog.getByLabel("Cash in").fill("200");
  await dialog.getByLabel("Points when you started").fill("1260"); // above the reading of 1,250 taken while playing
  await dialog.getByRole("button", { name: "Cash out" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Cash in can only go up while playing; correct it after cashing out.");
  await dialog.getByLabel("Cash in").fill("400");
  await expect(dialog).toContainText("$600.00 from points");
  await expect(dialog).toContainText("Net result−$50.00");
  await dialog.getByRole("button", { name: "Cash out" }).dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Cashed out." })).toHaveCount(1);
  expect(await savedSessions(page)).toMatchObject([{ cashInCents: 40_000, cashOutCents: 35_000, pointsBefore: 1260, pointsAfter: 1300, coinInSource: "points" }]);

  await startSession(page);
  await page.clock.fastForward(30 * 60_000);
  await readPoints(page, "1210");
  await page.clock.fastForward(30 * 60_000);
  await live.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Pause" }).click();
  await live.getByRole("button", { name: "Cash out" }).click();
  await dialog.getByLabel("Cash out amount").fill("300");
  await dialog.getByLabel("Points at cash-out").fill("");
  await expect(dialog).toContainText("hands/hr");
  const preview = (await dialog.locator(".cashout-preview").textContent())!.match(/Coin-in(\$[\d,.]+) estimated/)![1];
  await dialog.getByRole("button", { name: "Cash out" }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("region", { name: "What each session cost" }).getByRole("row").nth(1)).toContainText(`${preview}estimated`);
  expect((await savedSessions(page))[1].pointsAfter).toBeUndefined();
});

test("cash-out picks up what another tab changed instead of overwriting it", async ({ page, context }) => {
  await planTrip(page);
  await startSession(page);
  await page.getByRole("region", { name: "Casino session" }).getByRole("button", { name: "Cash out" }).click();
  const dialog = page.getByRole("dialog", { name: "Cash out" });
  await dialog.getByLabel("Cash out amount").fill("250");
  const other = await context.newPage();
  await other.goto("/#/cruise");
  const live = other.getByRole("region", { name: "Casino session" });
  await live.getByRole("button", { name: "Add cash" }).click();
  await other.getByLabel("Cash amount").fill("100");
  await other.getByRole("button", { name: "Save" }).click();
  await expect(live).toContainText("Cash in$400.00");

  await expect(dialog.getByRole("alert")).toContainText("This session just changed");
  await expect(dialog.getByLabel("Cash in")).toHaveValue("400.00");
  await expect(dialog.getByLabel("Cash out amount")).toHaveValue("250");
  await expect(dialog).toContainText("Net result−$150.00");
  await live.getByRole("button", { name: "Cash out" }).click();
  await other.getByLabel("Cash out amount").fill("260");
  await other.getByRole("dialog").getByRole("button", { name: "Cash out" }).click();
  await expect(live).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toHaveText("This casino session has already been cashed out.");
  await dialog.getByRole("button", { name: "Cash out" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("This casino session has already been cashed out.");
  expect(await savedSessions(page)).toMatchObject([{ cashInCents: 40_000, cashOutCents: 26_000 }]);
});

test("every action in a session's menu can be reached, on any row and at any width", async ({ page }) => {
  await planTrip(page);
  const addSessions = (count: number) => page.evaluate(async times => {
    const { casinoService, tripService } = await import("/src/services/cruise.ts" as string) as typeof import("../src/services/cruise");
    const [trip] = await tripService.list();
    for (let index = 0; index < times; index++) {
      const session = await casinoService.start({ tripId: trip.id, gameName: "9/6 Jacks or Better", denominationCents: 25, coins: 5, cashInCents: 10_000, pointsBefore: 100 });
      await casinoService.close(session.id, { pointsAfter: 110, cashOutCents: 9_000 });
    }
  }, count);
  const buttons = page.getByRole("button", { name: /^Actions for the session of/ }), menu = page.getByRole("menu"), items = page.getByRole("menuitem");
  /** Whether the middle and both ends of every item are on screen with nothing over them. */
  const reachable = () => items.evaluateAll(nodes => nodes.every(node => {
    const box = node.getBoundingClientRect(), y = (box.top + box.bottom) / 2;
    return [box.left + 4, (box.left + box.right) / 2, box.right - 4].every(x => node.contains(document.elementFromPoint(x, y)));
  }));
  await expect(page.locator(".toast")).toHaveCount(0); // "Trip planned." sits over the bottom of the page for a few seconds
  for (const [added, rows] of [[1, [0]], [2, [0, 1, 2]]] as const) {
    await addSessions(added);
    await expect(buttons).toHaveCount(rows.length);
    for (const width of [390, 375, 320, 1280]) {
      await page.setViewportSize({ width, height: width === 1280 ? 720 : 844 });
      for (const row of rows) for (const block of ["start", "center", "end"] as const) {
        // `start` leaves room for the sticky header, as a player's own scrolling would.
        await buttons.nth(row).evaluate((node, at) => { node.scrollIntoView({ block: at, inline: "end", behavior: "instant" }); if (at === "start") scrollBy({ top: -140, behavior: "instant" }); }, block);
        await buttons.nth(row).click();
        await expect(items.first()).toBeFocused();
        expect(await reachable(), `row ${row + 1} of ${rows.length}, ${width} px, ${block}`).toBe(true);
        await page.keyboard.press("Escape");
        await expect(buttons.nth(row)).toBeFocused();
      }
    }
  }

  // It stays with its button while the page scrolls, and closes when the table scrolls the button away.
  await page.setViewportSize({ width: 390, height: 844 });
  await buttons.first().evaluate(node => node.scrollIntoView({ block: "center", inline: "end", behavior: "instant" }));
  await buttons.first().click();
  const gap = async () => (await menu.boundingBox())!.y - (await buttons.first().boundingBox())!.y;
  const before = await gap(), scrolled = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(scrolled + 60);
  await expect.poll(gap).toBeCloseTo(before, 0);
  expect(await reachable()).toBe(true);
  await page.locator(".cruise-table").evaluate(node => { node.parentElement!.scrollLeft = 0; });
  await expect(menu).toHaveCount(0);

  await buttons.first().evaluate(node => node.scrollIntoView({ block: "center", inline: "end", behavior: "instant" }));
  await buttons.first().click();
  const box = (await items.first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("dialog", { name: "Correct this session" })).toBeVisible();
  await page.keyboard.press("Escape");
  await buttons.last().focus();
  for (const key of ["Enter", "ArrowDown", "ArrowUp", "Enter"]) await page.keyboard.press(key);
  await expect(page.getByRole("dialog", { name: "Correct this session" })).toBeVisible();
});

const DIALOG_SIZES = [[390, 844], [390, 664], [375, 667], [320, 568]] as const;
test("a refused cash-out shows why, wherever the dialog is scrolled, and a change elsewhere can't be saved over", async ({ page }) => {
  await planTrip(page);
  await startSession(page);
  await page.getByRole("region", { name: "Casino session" }).getByRole("button", { name: "Cash out" }).click();
  const dialog = page.getByRole("dialog", { name: "Cash out" }), alert = dialog.getByRole("alert"), save = dialog.getByRole("button", { name: "Cash out" });
  const inView = () => alert.evaluate(node => {
    const box = node.getBoundingClientRect(), modal = node.closest(".modal")!.getBoundingClientRect();
    return box.top >= Math.max(0, modal.top) && box.bottom <= Math.min(innerHeight, modal.bottom);
  });
  await dialog.getByLabel("Cash in").fill("250");
  await dialog.getByLabel("Cash out amount").fill("100");
  for (const [width, height] of DIALOG_SIZES) {
    await page.setViewportSize({ width, height });
    for (const [field, value, message] of [["Cash in", "250", /can only go up/], ["Hands played", "lots", /^Check the amounts/]] as const) {
      await dialog.getByLabel(field).fill(value);
      for (const attempt of [1, 2]) { // The second refusal sets the same message again.
        await save.scrollIntoViewIfNeeded();
        await save.click();
        await expect(alert).toHaveText(message);
        await expect.poll(inView, `${width}x${height}, ${field}, attempt ${attempt}`).toBe(true);
      }
    }
    await dialog.getByLabel("Hands played").fill("");
  }

  // Another write while notes are being typed: the notice comes into view and typing goes on. Cash in is now $400.
  const addCash = (submit: boolean) => page.evaluate(async click => {
    const { casinoService } = await import("/src/services/cruise.ts" as string) as typeof import("../src/services/cruise");
    const shown = click ? new Promise<void>(resolve => {
      const modal = document.querySelector(".modal")!;
      const watch = new MutationObserver(() => {
        if (!modal.querySelector("[role=alert]")?.textContent?.startsWith("This session just changed")) return;
        watch.disconnect();
        // A double tap that was already on its way when the notice appeared.
        for (let tap = 0; tap < 2; tap++) modal.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
        resolve();
      });
      watch.observe(modal, { childList: true, subtree: true, characterData: true });
    }) : undefined;
    await casinoService.addCash((await casinoService.live())!.id, 10_000);
    await shown;
  }, submit);
  await dialog.getByLabel("Cash in").fill("500");
  await dialog.getByLabel("Session notes").pressSequentially("Hot");
  await addCash(false);
  await expect(alert).toHaveText(/^This session just changed/);
  await expect.poll(inView).toBe(true);
  await expect(dialog.getByLabel("Session notes")).toBeFocused();
  await page.keyboard.type(" seat");
  await expect(dialog.getByLabel("Session notes")).toHaveValue("Hot seat");

  // Replace the first notice with another message, so the next one can be told apart.
  await page.waitForTimeout(1_100);
  await dialog.getByLabel("Hands played").fill("none");
  await save.click();
  await expect(alert).toHaveText(/^Check the amounts/);
  await dialog.getByLabel("Hands played").fill("");
  await addCash(true);
  await expect(alert).toHaveText(/^This session just changed/);
  await expect.poll(inView).toBe(true);
  expect(await savedSessions(page)).toMatchObject([{ endedAt: null, cashInCents: 50_000 }]);
  // Taps that keep coming get through once the notice has been up for a second.
  await dialog.getByLabel("Cash in").fill("600");
  for (let tap = 0; tap < 10 && await dialog.count(); tap++) {
    await page.evaluate(() => document.querySelector<HTMLButtonElement>(".modal button[type=submit]")?.click());
    await page.waitForTimeout(400);
  }
  await expect(dialog).toHaveCount(0);
  expect(await savedSessions(page)).toMatchObject([{ cashInCents: 60_000, cashOutCents: 10_000, notes: "Hot seat" }]);
});

test("a session with one point reading can be corrected, and saves what the preview shows", async ({ page }) => {
  await planTrip(page);
  await holdClock(page);
  await startSession(page);
  await page.clock.fastForward(60 * 60_000);
  const live = page.getByRole("region", { name: "Casino session" });
  await live.getByRole("button", { name: "Cash out" }).click();
  await page.getByLabel("Cash out amount").fill("250");
  await page.getByRole("dialog").getByRole("button", { name: "Cash out" }).click();
  await expect(live).toHaveCount(0);
  await page.getByRole("button", { name: /^Actions for the session of/ }).click();
  await page.getByRole("menuitem", { name: "Correct readings" }).click();
  const dialog = page.getByRole("dialog", { name: "Correct this session" });
  await dialog.getByLabel("Cash in").fill("350");
  await expect(dialog).toContainText("$750.00 estimated");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await page.clock.resume();
  await page.reload();
  const row = page.getByRole("region", { name: "What each session cost" }).getByRole("row").nth(1);
  await expect(row).toContainText("$750.00estimated");
  await expect(row).toContainText("−$100.00");
  expect(await savedSessions(page)).toMatchObject([{ cashInCents: 35_000, pointsBefore: 1200, coinInSource: "estimate", coinInCents: 75_000 }]);
});

test("a session's menu opens from a button that is scrolled out of the table, or nearly", async ({ page }) => {
  await planTrip(page);
  await startSession(page);
  await page.getByRole("region", { name: "Casino session" }).getByRole("button", { name: "Cash out" }).click();
  await page.getByLabel("Cash out amount").fill("250");
  await page.getByRole("dialog").getByRole("button", { name: "Cash out" }).click();
  const button = page.getByRole("button", { name: /^Actions for the session of/ }), first = page.getByRole("menuitem", { name: "Correct readings" });
  await expect(button).toHaveCount(1);
  await expect(page.locator(".toast")).toHaveCount(0);
  /** Scrolls the table so that `showing` px of the button are inside it. */
  const show = (showing: number) => button.evaluate((node, px) => {
    const box = node.closest(".table-scroll")!;
    node.scrollIntoView({ block: "center", behavior: "instant" });
    box.scrollLeft = 0;
    box.scrollLeft = Math.max(0, node.getBoundingClientRect().left - box.getBoundingClientRect().right + px);
  }, showing);
  const reached = () => first.evaluate(node => {
    const box = node.getBoundingClientRect(), button = document.querySelector("[aria-expanded=true]")!, at = button.getBoundingClientRect(), table = button.closest(".table-scroll")!.getBoundingClientRect();
    return node.contains(document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)) && at.left >= table.left - 1 && at.right <= table.right + 1;
  });
  for (const width of [390, 375, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const key of ["Enter", "ArrowDown"]) {
      await button.focus();
      await show(0);
      await page.keyboard.press(key);
      await expect(first, `${key} at ${width} px`).toBeFocused();
      expect(await reached()).toBe(true);
      await page.keyboard.press("Escape");
      await expect(button).toBeFocused();
    }
    await show(8);
    const box = (await button.boundingBox())!;
    await page.mouse.click(box.x + 4, box.y + box.height / 2);
    await expect(first).toBeFocused();
    expect(await reached()).toBe(true);
    // Scrolling the button away closes the menu, and focus goes back to the button, not the page.
    await button.evaluate(node => { node.closest(".table-scroll")!.scrollLeft = 0; });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(button).toBeFocused();
  }
});
