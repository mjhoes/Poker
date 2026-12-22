import { readChart } from "@perfect-draw/engine";
import type { Card, GameFamilyId, StrategyList } from "@perfect-draw/engine";
import type { LadderTier } from "../worker/engine-api";
import { maskIndexes, shortCard } from "./cards";
import { namesApart, shortHoldName } from "./hold-names";

/** Two holds worth this close count as equal, as in the grade (`gradeDecision`). */
const EPSILON = 1e-9;
const COUNT = ["", "that card", "those two cards", "those three cards", "those four cards", "those five cards"];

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
  const own = shortHoldName(chart.place.label, familyId), line = chart.place.line + 1;
  const Chart = chartName[0].toUpperCase() + chartName.slice(1);
  const reason = chart.against(held);
  // The verdict above shows one best hold. Where the chart's is another one worth as much, say that it is.
  const equal = (mask: number, label?: string) =>
    mask !== best.mask && (!label || shortHoldName(label, familyId) !== shortHoldName(best.label, familyId))
      ? ` ${cards(mask)} is worth the same as the best hold shown.` : "";

  if (!chart.right) {
    const expert = tier === "Expert" ? null : read("Expert");
    const [name, expertName] = expert?.right ? namesApart(chart.place.label, expert.place.label, familyId) : [own, ""];
    // A twin of the chart's hold (the same line and value in another suit) is what the chart says too.
    const followed = reason.kind === "same" && Math.abs(valueOf(held) - valueOf(chart.mask)) <= EPSILON;
    return (followed ? `You followed ${chartName} (line ${line}, ${name}), but it's wrong for this hand.`
      : `${Chart} is wrong for this hand: it says line ${line}, ${name}.`)
      + (expert?.right ? ` Expert line ${expert.place.line + 1} is right: ${expertName}.${equal(expert.mask, expert.place.label)}`
        : expert ? " Expert is wrong here too." : "");
  }
  switch (reason.kind) {
    case "line": {
      const [pick, other] = namesApart(chart.place.label, reason.place.label, familyId);
      return `${Chart}: line ${line}, ${pick}, comes before line ${reason.place.line + 1}, ${other}.${equal(chart.mask, chart.place.label)}`;
    }
    case "order": {
      const [pick, other] = namesApart(chart.place.label, reason.place.label, familyId);
      return `${Chart}: line ${line} lists ${pick} before ${other}.${equal(chart.mask, chart.place.label)}`;
    }
    case "extra_cards": {
      const count = maskIndexes(reason.mask).length;
      return `${Chart}: line ${line}, ${own}. Hold ${count === 2 && /^(?:D0_)?[HL]P/.test(chart.place.label) ? "the pair" : COUNT[count]} alone.${equal(reason.mask)}`;
    }
    case "off_chart":
      return `${Chart}: line ${line}, ${own}. Your hold isn't on the chart.${equal(chart.mask, chart.place.label)}`;
    case "same": return null; // The chart's own hold: not a miss.
  }
}
