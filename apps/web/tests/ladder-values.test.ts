import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { analyzeHandFast, chartLineIndex, chartLineValues, clearTrainingCache, describeHold, getCanonicalHands, refinementKey, registerTrainingAnalysis, strategyChoice } from "@perfect-draw/engine";
import { analysisKey, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { loadPrecomputedAnalysis, loadPrecomputedManifest } from "@perfect-draw/precomputed";
import { holdValueText, lineValueText } from "../src/training/hold-values";
import { ladderHandText } from "../src/training/RoundB";
import type { LadderState } from "../src/training/plans";

/*
 * What each hold of a chart is worth, over every built-in table's three charts, from the real precomputed values. The
 * figures are checked against the hand solver and the analyzer's own chart lookup, not the code that groups the deals.
 */
const assets = fileURLToPath(new URL("../../../packages/precomputed/assets/", import.meta.url));
const fromDisk = (async (url: string) => new Response(await readFile(assets + url.split("/").pop()))) as unknown as typeof fetch;
async function load(id: string) {
  clearTrainingCache(); // one table at a time: each is large
  const analysis = await loadPrecomputedAnalysis(id, await loadPrecomputedManifest({ fetch: fromDisk }), { fetch: fromDisk });
  registerTrainingAnalysis(analysisKey(analysis.familyId, analysis.valueVector, analysis.betCoins), analysis);
  return analysis;
}
const TIERS = ["Beginner", "Intermediate", "Expert"] as const;
const value = (low: number, typical: number, high: number) => ({ low, typical, high, always: low === high });

describe("what a chart's holds are worth", () => {
  afterAll(() => clearTrainingCache());
  for (const table of PAY_TABLE_LIBRARY) it(`gives every hold a figure from its own deals (${table.slug})`, async () => {
    const analysis = await load(table.id), hands = getCanonicalHands();
    for (const tier of TIERS) {
      const list = analysis.strategyLists.find(item => item.tier === tier)!, index = chartLineIndex(list), values = chartLineValues(list, index);
      expect(values.map(line => line.length)).toEqual(list.lines.map(line => line.alternatives?.length ?? 1));
      // A few hundred deals, solved again: the chart's line and hold, and the value counted for it.
      for (let h = tier.length; h < hands.length; h += 997) {
        if (!index.optimal[h]) continue;
        const solved = analyzeHandFast(hands[h].hand, analysis.valueVector, analysis.familyId), choice = strategyChoice(solved, list)!;
        const line = list.lines[choice.line!], pattern = describeHold(hands[h].hand, choice.mask, list.familyId);
        expect(index.line[h]).toBe(choice.line);
        expect([refinementKey(pattern, list.refinement), pattern.base]).toContain((line.alternatives ?? [line.label])[index.at[h]]);
        expect(analysis.perHand.get(hands[h].id)!.ev).toBeCloseTo(solved.best.ev, 9);
      }
      // Each line's figures, averaged by how often its holds come up, are the line's own average.
      const sums = list.lines.map((_, at) => values[at].map(() => ({ weight: 0, ev: 0, least: Infinity, most: 0 })));
      hands.forEach((hand, h) => {
        if (!index.optimal[h]) return;
        const sum = sums[index.line[h]][index.at[h]], { ev } = analysis.perHand.get(hand.id)!;
        sum.weight += hand.weight; sum.ev += ev * hand.weight; sum.least = Math.min(sum.least, ev); sum.most = Math.max(sum.most, ev);
      });
      values.forEach((line, at) => line.forEach((hold, i) => {
        const sum = sums[at][i], where = `${tier} line ${at + 1}, hold ${i + 1}`;
        // Only a line the ladder never deals has a hold without a figure.
        if (!hold) { expect(sum.weight, where).toBe(0); expect(index.dealable[at], where).toEqual([]); return; }
        expect(hold.typical, where).toBeCloseTo(sum.ev / sum.weight, 6);
        expect(hold.low, where).toBeGreaterThanOrEqual(sum.least); expect(hold.high, where).toBeLessThanOrEqual(sum.most);
        expect(hold.always, where).toBe(sum.most - sum.least < 1e-9);
        // As shown, the typical value is never outside its own range.
        const [low, typical, high] = [hold.low, hold.typical, hold.high].map(ev => Math.round(ev / analysis.betCoins * 100));
        expect(typical, where).toBeGreaterThanOrEqual(low); expect(typical, where).toBeLessThanOrEqual(high);
      }));
    }
  }, 120_000);

  it("9/6 Jacks or Better's known values: a high pair 154%, 4 to a Flush 122%, a low pair 82%, nothing 36%", async () => {
    const analysis = await load(PAY_TABLE_LIBRARY.find(table => table.slug === "jacks-or-better-9-6")!.id);
    const list = analysis.strategyLists.find(item => item.tier === "Beginner")!, values = chartLineValues(list, chartLineIndex(list));
    const text = (line: number) => lineValueText({ values: values[line - 1] }, analysis.betCoins);
    expect(text(2)).toBe("These holds are typically worth 2.4 to 25 times your bet.");
    expect(text(3)).toBe("Always worth 154% of your bet.");
    expect(text(5)).toBe("Typically worth 122% of your bet. Usual range: 115% to 128%.");
    expect(text(6)).toBe("Always worth 82% of your bet.");
    expect(text(12)).toBe("These holds are typically worth 48% to 52% of your bet.");
    expect(text(15)).toBe("Typically worth 36% of your bet.");
    expect(values[0].map(hold => holdValueText(hold!, analysis.betCoins))).toEqual([
      { typical: "800×", range: null }, { typical: "50×", range: null }, { typical: "18.7×", range: "18.4–19.7×" }]);
  }, 120_000);

  it("says a value in one unit, and leaves out a range that reads as one number", () => {
    expect(holdValueText(value(5.745, 6.085, 6.383), 5)).toEqual({ typical: "122%", range: "115–128%" });
    expect(holdValueText(value(1.79, 1.8, 1.81), 5)).toEqual({ typical: "36%", range: null });
    expect(holdValueText(value(45, 50.5, 60), 5)).toEqual({ typical: "10.1×", range: "9–12×" });
    expect(lineValueText({ values: [null] }, 5)).toBeNull();
    expect(lineValueText({ values: [value(50, 50.5, 60)] }, 5)).toBe("Typically worth 10.1 times your bet. Usual range: 10× to 12×.");
    expect(lineValueText({ values: [value(2.4, 2.4, 2.4), null, value(2.41, 2.41, 2.41)] }, 5)).toBe("These holds are typically worth 48% of your bet.");
  });
});

describe("what a ladder hand is for", () => {
  const text = (lines: number[], step: number) => ladderHandText({ tier: "Beginner", lines, step, streak: 1, taught: step, fresh: 0, pending: null, answered: null, progressAt: 0 } as LadderState);
  it("names only lines that are dealt", () => {
    expect(text([0, 1, 2, 3], 2)).toBe("Mixed practice: lines 1 and 2.");
    expect(text([0, 1, 2, 3], 4)).toBe("Mixed practice: lines 1 to 4.");
    expect(text([0, 1, 3], 3)).toBe("Mixed practice: lines 1 to 4, except 3.");
    expect(text([0, 2], 2)).toBe("Mixed practice: lines 1 to 3, except 2.");
    expect(text([0, 2, 4], 3)).toBe("Mixed practice: lines 1 to 5, except 2 and 4.");
    expect(text([0, 1, 5], 3)).toBe("Mixed practice: lines 1 to 6, except 3, 4, 5.");
    expect(text([0, 1], 3)).toBe("Mixed practice: every line you've learned.");
  });
});
