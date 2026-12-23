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

/**
 * Where a chart prints a hold, by the hold's name at the chart's level of detail (`refinementKey`), or null where it
 * doesn't. The one set of matching rules every use of a chart shares.
 */
export function chartNames(list: Pick<StrategyList, "lines" | "refinement">): (name: string) => ChartPlace | null {
  const flat = list.lines.flatMap((line: StrategyLine, index) => (line.alternatives ?? [line.label]).map(label => ({ label, line: index })));
  const priority = new Map(flat.map(({ label }, rank) => [label, rank]));
  return name => {
    // On a penalty chart a hold can match its own line and the one without the penalties: the higher of the two counts.
    const specific = priority.get(name), generic = list.refinement === 2 ? priority.get(name.split("|")[0]) : undefined;
    const rank = specific === undefined ? generic : generic === undefined ? specific : Math.min(specific, generic);
    return rank === undefined ? null : { ...flat[rank], rank };
  };
}
/** `chartNames` for a hold of a hand. */
export function chartPlaces(list: Pick<StrategyList, "lines" | "refinement">): (pattern: HoldPattern) => ChartPlace | null {
  const placeOf = chartNames(list);
  return pattern => isChartLabel(pattern.base) ? placeOf(refinementKey(pattern, list.refinement)) : null;
}

/** Why a chart picks its own hold over another one:
 * - `same`: this is its hold, or one of the same name with nothing extra, which the tie rule puts second. On some pay tables
 *   that one is worth less: its name leaves out the penalty cards the tie rule goes by.
 * - `line`: the other is on a lower line. `order`: on the same line, but listed later.
 * - `extra_cards`: the other is `mask`, a hold the chart's own line names (not always its pick, see `same`), with more cards kept.
 * - `off_chart`: the other isn't on the chart. */
export type ChartReason = { readonly kind: "line" | "order"; readonly place: ChartPlace }
  | { readonly kind: "extra_cards"; readonly mask: number } | { readonly kind: "off_chart" | "same" };
export interface ChartReading {
  /** The hold the chart picks, and where it prints it. */
  readonly mask: number;
  readonly place: ChartPlace;
  /** Why the chart doesn't pick this other hold. */
  readonly against: (mask: number) => ChartReason;
}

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
    return { mask, place: placeOf(pattern), preference: holdPreference(pattern) };
  });
  const top = Math.min(...holds.map(hold => hold.place?.rank ?? Infinity));
  // Every hold the chart's line names, its own pick first.
  const named = holds.filter(hold => hold.place?.rank === top).sort((a, b) => b.preference - a.preference || order[a.mask] - order[b.mask]);
  if (!named.length) return null;
  const { mask } = named[0], place = named[0].place!;
  return { mask, place, against: other => {
    const hold = holds[other];
    if (!hold) throw new RangeError("Hold mask must be an integer from 0 to 31.");
    if (hold.place && hold.place.rank !== place.rank) return { kind: hold.place.line === place.line ? "order" : "line", place: hold.place };
    const inside = named.find(twin => twin.mask && twin.mask !== other && (other & twin.mask) === twin.mask);
    if (other !== mask && inside) return { kind: "extra_cards", mask: inside.mask };
    return { kind: hold.place ? "same" : "off_chart" };
  } };
}
