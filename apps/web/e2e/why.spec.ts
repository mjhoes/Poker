import { expect, test } from "@playwright/test";
import { chooseMask, createPlayTable, readPlayState } from "./play-helpers";

test("after a mistake the ranked holds explain why the best hold is better, hand by hand", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await createPlayTable(page, { amount: "100" });
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: "Show after draw", exact: true }).click();
  await page.keyboard.press("Escape");

  // On a phone the pay table shows one column and no visible header row, but screen readers still hear "N coins".
  const paytable = page.locator(".paytable");
  await expect(paytable.getByRole("columnheader", { name: /^\d coins?$/ })).toHaveCount(2);
  expect(await paytable.locator("thead").first().evaluate(node => node.getBoundingClientRect().height)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  const analysis = (await readPlayState(page)).sessions[0].state.analysis!;
  const ranked = [...analysis.results].sort((x, y) => y.ev - x.ev);
  const worst = ranked[ranked.length - 1];
  await chooseMask(page, worst.mask);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(page.getByRole("button", { name: "Deal hand", exact: true })).toBeVisible();

  // The verdict: the stable heading, then where the hold ranked out of every hold.
  const grade = page.locator(".grade-mistake");
  const place = 1 + analysis.results.filter(row => row.ev > worst.ev + 1e-9).length;
  await expect(grade.getByRole("heading", { level: 3 })).toHaveText("A different hold was stronger");
  await expect(grade.locator(".verdict-rank")).toHaveText(new RegExp(`^Yours: ${place}(st|nd|rd|th) best of ${analysis.results.length} holds$`));
  await expect(grade.getByRole("img", { name: /^Dealt .+\. The best hold keeps .+\. You kept / })).toBeVisible();

  // The top five, then the player's own hold below a gap; it opens by itself with the why.
  const list = grade.getByRole("list", { name: "Top holds, best first" });
  await expect(list.locator(".hold-option")).toHaveCount(6);
  await expect(list.locator(".hold-option.is-mine")).toContainText("yours");
  const why = grade.getByRole("region", { name: "Why the best hold beats your hold" });
  await expect(why.locator(".hold-option-why")).toContainText(/is worth more by ([\d.]+% of|[\d,.]+\s×) your bet/);
  await expect(why.getByRole("img", { name: /^Best: / })).toBeVisible();
  await expect(why.getByRole("img", { name: /^Yours: / })).toBeVisible();
  await expect(why.getByRole("list", { name: "Biggest differences, for the best hold" }).getByRole("listitem").first()).toBeVisible();
  const gap = (ranked[0].ev - worst.ev) / 5 * 100; // of a 5-coin bet
  await expect(list.locator(".hold-option.is-mine .hold-option-gap")).toHaveText(gap >= 1000 ? /^−[\d,.]+×$/ : new RegExp(`^−(${gap.toFixed(1)}|${gap.toFixed(2)})%$`));

  // The full table replaces the chips and stays open on later hands.
  await why.getByRole("button", { name: "Full breakdown: chances for every hand" }).click();
  await expect(why.locator(".hold-table tbody tr.is-decisive").first()).toBeVisible();
  await expect.poll(async () => (await page.evaluate(async () => {
    const { useAppStore } = await import("/src/state/app-store.ts" as string) as typeof import("../src/state/app-store");
    return useAppStore.getState().fullBreakdown;
  }))).toBe(true);

  // Another row opens in its place; one open row at a time.
  await list.locator(".hold-option").nth(1).getByRole("button").click();
  await expect(grade.getByRole("region")).toHaveCount(1);
  await expect(grade.getByRole("region", { name: /^Why the best hold beats (this hold|the runner-up)$/ }).locator(".hold-table")).toBeVisible();

  // Nothing is wider than the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  // The open row clips what overflows it, so check inside it too, down to the narrowest iPhone (320 with Display Zoom).
  const clipped = (selector: string) => page.evaluate(selector => {
    const box = document.querySelector(selector) as HTMLElement;
    return box.scrollWidth - box.clientWidth;
  }, selector);
  for (const width of [390, 375, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await clipped(".hold-option-body"), `breakdown overflow at ${width}px`).toBe(0);
    // The machine clips the pay table too (it cut off the right-hand pays at 320).
    expect(await clipped(".paytable"), `pay table overflow at ${width}px`).toBe(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // Hide folds it to the verdict; "Compare holds" brings it back.
  await grade.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(grade.locator(".hold-options")).toHaveCount(0);
  await grade.getByRole("button", { name: "Compare holds" }).click();
  await expect(grade.locator(".hold-options")).toBeVisible();
  expect(errors).toEqual([]);
});

test("an optimal hold starts closed and compares itself with the runner-up", async ({ page }) => {
  await createPlayTable(page, { amount: "100" });
  await page.getByRole("button", { name: "Table settings", exact: true }).click();
  await page.getByRole("button", { name: "Show after draw", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Deal hand", exact: true }).click();
  await expect(page.getByRole("button", { name: "Draw", exact: true })).toBeEnabled();
  const analysis = (await readPlayState(page)).sessions[0].state.analysis!;
  await chooseMask(page, analysis.best.mask);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  const grade = page.locator(".grade-optimal");
  await expect(grade.getByRole("heading", { name: "Optimal hold", exact: true })).toBeVisible();
  await expect(grade.locator(".hold-options")).toHaveCount(0);
  await grade.getByRole("button", { name: "Compare holds" }).click();
  await expect(grade.getByText(`Best of ${analysis.results.length} holds`)).toBeVisible();
  await expect(grade.getByRole("region", { name: "Why the best hold beats the runner-up" })).toBeVisible();
  await expect(grade.getByRole("img", { name: /^Dealt / })).not.toHaveAccessibleName(/You kept/);
});
