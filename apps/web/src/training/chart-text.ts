import { gradeLabel } from "../table/Feedback";
import type { LadderChart, StrategyCitation } from "../worker/engine-api";

/*
 * A strategy chart line in words. A line can group several holds; they're in order, not interchangeable: the engine
 * plays the first one the hand has (each has its own priority) and compares holds by the tie-break rule only when the
 * hand has several of that same one. So they're joined with "else", never "or".
 */
export const ALTERNATIVES_JOIN = ", else ";
export const chartLineText = (line: Pick<LadderChart["lines"][number], "label" | "alternatives">, familyId: string) =>
  (line.alternatives ?? [line.label]).map(label => gradeLabel(label, familyId)).join(ALTERNATIVES_JOIN);
/** How to read a line with "else", for any chart that has one. */
export const ALTERNATIVES_NOTE = "Where a line lists holds joined by “else”, they're in order: hold the first one your hand has.";

/**
 * A line too long to read at a glance on a phone (a Deuces Wild line can fill a screen), cut short: its first holds, as many
 * as fit a few rows, and always `example`, the hold its example hand shows ("A, else B, … else F…"). Null: show it whole.
 */
export function chartLineStart(line: Pick<LadderChart["lines"][number], "label" | "alternatives">, familyId: string, example?: string) {
  const { alternatives } = line;
  if (!alternatives || chartLineText(line, familyId).length <= 200) return null;
  const at = example === undefined ? -1 : alternatives.indexOf(example), last = alternatives.length - 1;
  const text = (count: number) => {
    const first = chartLineText({ ...line, alternatives: alternatives.slice(0, count) }, familyId);
    return at < count ? first : `${first}${at > count ? ", … else " : ALTERNATIVES_JOIN}${chartLineText({ label: alternatives[at] }, familyId)}`;
  };
  let count = 1;
  while (count < last && text(count + 1).length <= 130) count++;
  if (count === last && at === last) return null; // nothing left out
  return text(count) + (at === last ? "" : "…");
}

/** A cited line in words: the hold on it that this hand has and, where the line lists several, all of them in order. */
export function citedLineText({ lineLabel, label, familyId }: Pick<StrategyCitation, "label" | "familyId"> & { lineLabel: string }) {
  const alternatives = lineLabel.split(" / ");
  return alternatives.length === 1 ? { hold: gradeLabel(lineLabel, familyId), whole: null }
    : { hold: gradeLabel(label, familyId), whole: chartLineText({ label: lineLabel, alternatives }, familyId) };
}

/** Beside the choice of chart: how much there is to learn, and what it gives up, from the chart's own figures. */
export const chartFiguresText = (chart: { lineCount: number; returnPct: number; optimalReturnPct: number }) =>
  `Your chart everywhere in the app: ${chart.lineCount} lines. Followed exactly, it returns ${chart.returnPct.toFixed(3)}% (perfect play: ${chart.optimalReturnPct.toFixed(3)}%).`;
