import { readChart } from "@perfect-draw/engine";
import type { Card, ChartTieReason, GameFamilyId, StrategyList } from "@perfect-draw/engine";
import type { LadderTier } from "../worker/engine-api";
import { maskIndexes, shortCard } from "./cards";
import { namesApart, shortHoldName } from "./hold-names";

/** Two holds worth this close count as equal, as in the grade (`gradeDecision`). */
const EPSILON = 1e-9;
const COUNT = ["", "that card", "those two cards", "those three cards", "those four cards", "those five cards"];
/** What CHART_TIE_RULE goes by, in words. */
const TIE: Record<ChartTieReason, string> = {
  penalties: "the one that throws away fewer cards it could use",
  flush_penalties: "the one that throws away fewer cards of its suit",
  straight_penalties: "the one that throws away fewer cards its straight could use",
  fewer_cards: "the one with fewer cards",
  higher_ranks: "the one with higher cards",
  suits: "one by its suits, as their ranks are the same",
};

export interface ChartRuleInput {
  hand: readonly number[];
  familyId: string;
  /** Every hold's value for this hand, from the engine. */
  results: readonly { mask: number; label: string; ev: number }[];
  best: { mask: number; label: string; ev: number };
  held: number;
  /** The table's charts to memorize. */
  charts: readonly StrategyList[];
  tier: LadderTier;
  /** How the text names the chart, mid-sentence. */
  chartName?: string;
}

/**
 * After a miss: the chart line that finds the best hold, and why it comes before the hold that was played, in one or two
 * sentences. The engine reads the chart (`readChart`) and values the holds; this only words what it found. Where the
 * chart's own hold isn't a best one, it says so and never offers that line as the reason. Null when there's no such chart.
 */
export function chartRuleText({ hand, familyId, results, best, held, charts, tier, chartName = "your chart" }: ChartRuleInput): string | null {
  const read = (wanted: LadderTier) => {
    const list = charts.find(chart => chart.tier === wanted);
    const reading = list ? readChart(hand as readonly Card[], familyId as GameFamilyId, list) : null;
    return reading && { ...reading, right: best.ev - valueOf(reading.mask) <= EPSILON };
  };
  const valueOf = (mask: number) => results.find(row => row.mask === mask)!.ev;
  const cards = (mask: number) => maskIndexes(mask).map(index => shortCard(hand[index])).join(" ") || "Drawing five";
  const chart = read(tier);
  if (!chart) return null;
  const line = (place: { line: number }, name: string) => `line ${place.line + 1}, ${name}`;
  const own = shortHoldName(chart.place.label, familyId);
  const Chart = chartName[0].toUpperCase() + chartName.slice(1);
  const reason = chart.against(held);
  // The verdict above shows one best hold. Where the chart's is another one worth as much, say that it is.
  const equal = (pick: { mask: number; place: { label: string } }, always = false) =>
    pick.mask !== best.mask && (always || shortHoldName(pick.place.label, familyId) !== shortHoldName(best.label, familyId))
      ? ` ${cards(pick.mask)} is worth the same as the best hold shown.` : "";

  if (!chart.right) {
    // A twin of the chart's hold (the same line and value in another suit) is what the chart says too.
    const followed = reason.kind === "same" || reason.kind === "tie" && Math.abs(valueOf(held) - valueOf(chart.mask)) <= EPSILON;
    const expert = tier === "Expert" ? null : read("Expert");
    const [name, expertName] = expert?.right ? namesApart(chart.place.label, expert.place.label, familyId) : [own, ""];
    const says = followed ? `You followed ${chartName}: ${line(chart.place, name)}. But this hand is an exception`
      : `This hand is an exception to ${chartName}, which says ${line(chart.place, name)}`;
    return says + (expert?.right ? `. The Expert chart has it: ${line(expert.place, expertName)}.${equal(expert)}`
      : expert ? ". The Expert chart misses it too." : followed ? " it doesn't cover." : ".");
  }
  switch (reason.kind) {
    case "line": {
      const [pick, other] = namesApart(chart.place.label, reason.place.label, familyId);
      return `${Chart}: ${line(chart.place, pick)}, comes before ${line(reason.place, other)}.${equal(chart)}`;
    }
    case "order": {
      const [pick, other] = namesApart(chart.place.label, reason.place.label, familyId);
      return `${Chart}: line ${chart.place.line + 1} lists ${pick} before ${other}.${equal(chart)}`;
    }
    case "extra_cards": {
      const count = maskIndexes(chart.mask).length;
      return `${Chart}: ${line(chart.place, own)}. Hold ${count === 2 && /^(?:D0_)?[HL]P/.test(chart.place.label) ? "the pair" : COUNT[count]} alone.${equal(chart, true)}`;
    }
    case "tie":
      return `${Chart}: ${line(chart.place, own)}, fits more than one hold here. It takes ${TIE[reason.tie]}: ${cards(chart.mask)}${chart.mask === best.mask ? "" : ", worth the same as the best hold shown"}.`;
    case "off_chart":
      return `${Chart}: ${line(chart.place, own)}. Your hold isn't on the chart.${equal(chart)}`;
    case "same": return null; // Not a miss.
  }
}
