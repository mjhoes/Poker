import { canonicalMaskOrder, holdPreference, isChartLabel } from "./hold-policy";
import { describeHoldUnchecked, refinementKey } from "./labels";
import type { HoldPattern } from "./labels";
import type { StrategyLine, StrategyList } from "./strategies";
import type { Card, GameFamilyId } from "./types";

/** A hold's place on a chart: the line, which of that line's holds it is, and that hold's place in the whole order. */
export interface ChartPlace {
  /** Index into `list.lines`. */
  readonly line: number;
  /** The hold as the line prints it: the line's label, or the one of its alternatives that matches. */
  readonly label: string;
  readonly rank: number;
}

/** Where a chart prints a hold, or null where it doesn't. The one set of matching rules every use of a chart shares. */
export function chartPlaces(list: Pick<StrategyList, "lines" | "refinement">): (pattern: HoldPattern) => ChartPlace | null {
  const flat = list.lines.flatMap((line: StrategyLine, index) => (line.alternatives ?? [line.label]).map(label => ({ label, line: index })));
  const priority = new Map(flat.map(({ label }, rank) => [label, rank]));
  return pattern => {
    if (!isChartLabel(pattern.base)) return null;
    const specific = priority.get(refinementKey(pattern, list.refinement)), generic = list.refinement === 2 ? priority.get(pattern.base) : undefined;
    const rank = specific === undefined ? generic : generic === undefined ? specific : Math.min(specific, generic);
    return rank === undefined ? null : { ...flat[rank], rank };
  };
}

/** The first thing in CHART_TIE_RULE that separates two holds of one name. */
export type ChartTieReason = "penalties" | "flush_penalties" | "straight_penalties" | "fewer_cards" | "higher_ranks" | "suits";
/** Why a chart picks its own hold over another one:
 * - `line`: the other is on a lower line. `order`: on the same line, but listed later. `tie`: the same name, separated by the tie rule.
 * - `extra_cards`: the pick's cards and more, which the chart has no other place for.
 * - `off_chart`: the other isn't on the chart. */
export type ChartReason = { readonly kind: "line" | "order"; readonly place: ChartPlace } | { readonly kind: "tie"; readonly tie: ChartTieReason }
  | { readonly kind: "extra_cards" | "off_chart" | "same" };
export interface ChartReading {
  /** The hold the chart picks, and where it prints it. */
  readonly mask: number;
  readonly place: ChartPlace;
  /** Why the chart doesn't pick this other hold (`same`: it does). */
  readonly against: (mask: number) => ChartReason;
}

const tieReason = (a: HoldPattern, b: HoldPattern): ChartTieReason =>
  a.flushPenalty + a.straightPenalty !== b.flushPenalty + b.straightPenalty ? "penalties"
  : a.flushPenalty !== b.flushPenalty ? "flush_penalties"
  : a.straightPenalty !== b.straightPenalty ? "straight_penalties"
  : a.heldRanks.length !== b.heldRanks.length ? "fewer_cards"
  : a.heldRanks !== b.heldRanks ? "higher_ranks" : "suits";

/**
 * A hand read down a chart whose lines have no exceptions (every chart to memorize): the first line with a hold in the
 * hand picks it; holds of one name go by the tie rule. Nothing here knows what a hold is worth. Null when no line fits.
 */
export function readChart(hand: readonly Card[], familyId: GameFamilyId, list: StrategyList): ChartReading | null {
  if (list.familyId !== familyId) throw new Error("Strategy and hand use different families.");
  if (list.lines.some(line => line.exceptions.length)) throw new Error("Only a chart without exceptions can be read this way.");
  const placeOf = chartPlaces(list), order = canonicalMaskOrder(hand);
  const holds = Array.from({ length: 32 }, (_, mask) => {
    const pattern = describeHoldUnchecked(hand, mask, familyId);
    return { mask, pattern, place: placeOf(pattern), preference: holdPreference(pattern) };
  });
  let pick: typeof holds[number] | null = null;
  for (const hold of holds) {
    if (hold.place && (!pick || hold.place.rank < pick.place!.rank || hold.place.rank === pick.place!.rank &&
      (hold.preference > pick.preference || hold.preference === pick.preference && order[hold.mask] < order[pick.mask]))) pick = hold;
  }
  if (!pick) return null;
  const { mask, place, pattern } = pick as typeof holds[number] & { place: ChartPlace };
  return { mask, place, against: other => {
    const hold = holds[other];
    if (!hold) throw new RangeError("Hold mask must be an integer from 0 to 31.");
    if (other === mask) return { kind: "same" };
    if (hold.place && hold.place.rank !== place.rank) return { kind: hold.place.line === place.line ? "order" : "line", place: hold.place };
    if (mask && (other & mask) === mask) return { kind: "extra_cards" };
    return hold.place ? { kind: "tie", tie: tieReason(pattern, hold.pattern) } : { kind: "off_chart" };
  } };
}
