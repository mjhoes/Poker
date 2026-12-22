import { describe, expect, it } from "vitest";
import { analyzeHandFast, getGameFamily, parseHand, standardVariant } from "@perfect-draw/engine";
import { getLibraryPayTable } from "@perfect-draw/paytables";
import { explainFacts } from "../src/ai/explain-facts";
import { betShare } from "../src/components/ui/BetShare";
import { compareHolds, comparisonSummary, holdBreakdown, oneIn } from "../src/table/hold-breakdown";

const table = getLibraryPayTable("jacks-or-better-9-6");
const analysis = analyzeHandFast(parseHand("Ah Kh Qh 7h 7c"), standardVariant.valueVector(table, 5, {}), table.familyId);
const royalDraw = 0b00111, sevens = 0b11000;

describe("why one hold beats another", () => {
  it("rebuilds each hold's expected value exactly from chance × pay", () => {
    for (const result of analysis.results) {
      const breakdown = holdBreakdown(analysis, result.mask);
      expect(breakdown.rows.reduce((sum, row) => sum + row.ev, 0)).toBeCloseTo(result.ev, 10);
    }
  });
  it("shows the royal draw's value: one royal in 1,081 draws is worth 3.70 credits", () => {
    const breakdown = holdBreakdown(analysis, royalDraw);
    const royal = breakdown.rows.find(row => row.rank === "ROYAL_FLUSH")!;
    expect(breakdown.drawCount).toBe(1081);
    expect(royal.count).toBe(1);
    expect(royal.ev).toBeCloseTo(4000 / 1081, 10);
    expect(oneIn(royal.count, breakdown.drawCount)).toBe("1 in 1,081");
  });
  it("names the final hands that decide the comparison and summarises them in plain words", () => {
    const comparison = compareHolds(analysis, royalDraw, sevens);
    expect(comparison.delta).toBeCloseTo(analysis.results.find(r => r.mask === royalDraw)!.ev - analysis.results.find(r => r.mask === sevens)!.ev, 10);
    expect(comparison.decisive[0]).toBe("ROYAL_FLUSH");
    const text = comparisonSummary(comparison, { a: "The best hold", b: "Your hold" }, 5);
    expect(text).toMatch(/^The best hold is worth more by 56\.3% of your bet, mostly from Royal Flush \(1 in 1,081 draws, \+74\.0%\)/);
  });
  it("gives the gap as the verdict does, also between holds worth 1,000% or more", () => {
    // Three deuces beat the made five of a kind by 5.7% of the bet: not "0.06 × your bet".
    const deuces = getLibraryPayTable("deuces-wild-full-pay");
    const dealt = analyzeHandFast(parseHand("2c 2d 2h 9s 9c"), standardVariant.valueVector(deuces, 5, {}), deuces.familyId);
    const comparison = compareHolds(dealt, 0b00111, 0b11111), names = { a: "The best hold", b: "Your hold" };
    expect(betShare(comparison.delta, 5, { long: true })).toBe("5.7% of your bet");
    const summary = comparisonSummary(comparison, names, 5);
    expect(summary).toContain("is worth more by 5.7% of your bet, mostly from");
    // The parts of each hold are in its own unit.
    expect(summary).toMatch(/\+\d+\.\d\d×\)/);
    const facts = explainFacts({
      hand: dealt.hand, gameName: "Deuces Wild", payTableName: deuces.name, coins: 5, comparison, summary,
      best: { mask: 0b00111, name: "Three deuces" }, other: { mask: 0b11111, name: "Five of a Kind", role: "Your hold" },
    });
    expect(facts.bestHoldIsWorthMoreBy).toBe("5.7% of your bet");
    expect([facts.bestHold.worth, facts.comparedHold.worth]).toEqual(["15.06\u00a0× your bet", "15.00\u00a0× your bet"]);
  });
  it("treats equal holds as equal", () => {
    const comparison = compareHolds(analysis, royalDraw, royalDraw);
    expect(comparisonSummary(comparison, { a: "A", b: "B" }, 5)).toBe("A and B are worth exactly the same: 138.7% of your bet.");
  });
  it("counts only paying hands as wins, even when a custom table pays zero for a made hand", () => {
    // Jacks or better pays nothing here: holding a high pair can still lose on every draw.
    const vector = [...standardVariant.valueVector(table, 5, {})];
    const jacksIndex = getGameFamily(table.familyId).handRanks.indexOf("JACKS_OR_BETTER");
    vector[jacksIndex] = 0;
    const zeroPairs = analyzeHandFast(parseHand("Jh Jc 2s 5d 9h"), vector, table.familyId);
    const pairOnly = holdBreakdown(zeroPairs, 0b00011);
    const paying = pairOnly.rows.filter(row => row.pay > 0).reduce((sum, row) => sum + row.probability, 0);
    expect(pairOnly.winProbability).toBeCloseTo(paying, 12);
    expect(pairOnly.winProbability).toBeLessThan(0.5);
    // A hold whose only outcomes pay zero never wins.
    const allHeld = holdBreakdown(zeroPairs, 0b11111);
    expect(allHeld.ev).toBe(0);
    expect(allHeld.winProbability).toBe(0);
  });
});
