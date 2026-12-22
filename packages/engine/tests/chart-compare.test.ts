import { describe, expect, it } from "vitest";
import { CHART_TIE_RULE, describeHold, isChartLabel, parseHand, preferHold, readChart } from "../src/index";
import type { ChartTieReason, GameFamilyId, Hand, StrategyList } from "../src/index";

const chart = (labels: (string | string[])[], familyId: GameFamilyId = "jacks_or_better", refinement: 0 | 1 | 2 = 0): StrategyList => ({
  analysisKey: "test", familyId, tier: "Beginner", refinement, returnPct: 99, costVsOptimal: 0, optimalDecisionFreq: 1, meetsTarget: true, forMemorization: true, tieBreakRule: CHART_TIE_RULE,
  lines: labels.map((label, rank) => ({ label: typeof label === "string" ? label : label.join(" / "), ...typeof label === "string" ? {} : { alternatives: label }, rank, exceptions: [], freq: 0, costIfIgnored: null })),
});
function deals(count: number): Hand[] {
  let seed = 424242;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  return Array.from({ length: count }, () => {
    const deck = Array.from({ length: 52 }, (_, card) => card);
    for (let i = 0; i < 5; i++) { const j = i + Math.floor(random() * (52 - i)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    return deck.slice(0, 5) as unknown as Hand;
  });
}

describe("reading a chart", () => {
  const list = chart([["RF", "SF"], "4FL", "LP", ["QJ_unsuited", "KJ_unsuited"], "DRAW5"]);
  it("says why the chart's hold comes before another one", () => {
    const flush = readChart(parseHand("9h 9c 4h 6h Kh"), "jacks_or_better", list)!;
    expect([flush.mask, flush.place]).toEqual([0b11101, { line: 1, label: "4FL", rank: 2 }]);
    expect(flush.against(0b00011)).toEqual({ kind: "line", place: { line: 2, label: "LP", rank: 3 } });
    expect(flush.against(0b10000)).toEqual({ kind: "off_chart" });
    expect(flush.against(0b11111)).toEqual({ kind: "extra_cards" });
    expect(flush.against(0b11101)).toEqual({ kind: "same" });
    const pair = readChart(parseHand("7c 7d Ks 4h 2c"), "jacks_or_better", list)!;
    expect(pair.against(0b00111)).toEqual({ kind: "extra_cards" }); // same name, same line
    const high = readChart(parseHand("Qc Jd Ks 4h 2c"), "jacks_or_better", list)!;
    expect(high.against(0b00110)).toEqual({ kind: "order", place: { line: 3, label: "KJ_unsuited", rank: 5 } });
    expect(high.against(0)).toEqual({ kind: "line", place: { line: 4, label: "DRAW5", rank: 6 } });
    // Drawing five is inside every hold: a kept card isn't "extra" to it.
    expect(readChart(parseHand("2c 4d 6h 8s 9c"), "jacks_or_better", list)!.against(1)).toEqual({ kind: "off_chart" });
  });
  it("gives the tie rule's own reason for two holds of one name", () => {
    const seen = new Set<ChartTieReason>();
    for (const familyId of ["jacks_or_better", "deuces_wild"] as const) for (const cards of deals(700)) {
      const groups = new Map<string, number[]>();
      for (let mask = 1; mask < 32; mask++) {
        const { base } = describeHold(cards, mask, familyId);
        if (isChartLabel(base)) groups.set(base, [...groups.get(base) ?? [], mask]);
      }
      for (const [label, masks] of groups) {
        const reading = readChart(cards, familyId, chart([label, "DRAW5"], familyId))!;
        expect(reading.mask).toBe(masks.reduce((best, mask) => preferHold(cards, mask, best, familyId) ? mask : best, -1));
        const a = describeHold(cards, reading.mask, familyId);
        for (const mask of masks) {
          const reason = reading.against(mask);
          if (reason.kind !== "tie") { expect(mask & reading.mask).toBe(reading.mask); continue; }
          const b = describeHold(cards, mask, familyId);
          const steps: Record<Exclude<ChartTieReason, "suits">, number> = { penalties: b.flushPenalty + b.straightPenalty - a.flushPenalty - a.straightPenalty,
            flush_penalties: b.flushPenalty - a.flushPenalty, straight_penalties: b.straightPenalty - a.straightPenalty, fewer_cards: b.heldRanks.length - a.heldRanks.length,
            higher_ranks: Number(a.heldRanks !== b.heldRanks) };
          const first = Object.entries(steps).find(([, by]) => by !== 0);
          expect(reason.tie).toBe(first?.[0] ?? "suits");
          if (first) expect(first[1]).toBeGreaterThan(0); // the pick wins it
          seen.add(reason.tie);
        }
      }
    }
    expect([...seen].sort()).toEqual(expect.arrayContaining(["fewer_cards", "higher_ranks", "penalties", "suits"]));
  });
  it("reads refined lines first, and only charts without exceptions", () => {
    const refined = chart(["1H_K|pen:none", "1H_K", "DRAW5"], "jacks_or_better", 2);
    expect(readChart(parseHand("Kc 2d 4h 6s 8d"), "jacks_or_better", refined)!.place).toEqual({ line: 0, label: "1H_K|pen:none", rank: 0 });
    expect(readChart(parseHand("Kc 2d 4h 6s 9c"), "jacks_or_better", refined)!.place.line).toBe(1);
    expect(readChart(parseHand("Kc 2d 4h 6s 8d"), "jacks_or_better", chart(["RF"]))).toBeNull();
    expect(() => readChart(parseHand("Kc 2d 4h 6s 8d"), "deuces_wild", refined)).toThrow(/famil/);
    const excepted = { ...list, lines: list.lines.map(line => ({ ...line, exceptions: [{ prefer: "LP", heldRanks: "", discardedRanks: "", flushPenalty: 0, straightPenalty: 0 }] })) };
    expect(() => readChart(parseHand("Kc 2d 4h 6s 8d"), "jacks_or_better", excepted)).toThrow(/exceptions/);
  });
});
