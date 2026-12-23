import { getCanonicalHands } from "./canonical";
import { chartNames } from "./chart-compare";
import { generateHand } from "./drills";
import { getTrainingContext } from "./training";
import type { ChartPlace } from "./chart-compare";
import type { DrillHand } from "./drills";
import type { StrategyList } from "./strategies";
import type { Hand } from "./types";

/**
 * Which line of a strategy chart picks the hold on each deal, for the Strategy Ladder: by canonical hand, the chart line
 * (index into `list.lines`) and whether the chart's hold is the best play there. The pick mirrors the chart scorer in
 * strategies.ts (highest line wins; ties go to the preferred hold), so each line's deals add up to its `freq`.
 */
export interface ChartLineIndex {
  /** Per canonical hand (getCanonicalHands() order): the line that picks the hold. */
  readonly line: Int16Array;
  /** Per canonical hand: which of that line's holds it is (index into its alternatives; 0 on a line with one hold). */
  readonly at: Uint16Array;
  /** Per canonical hand: 1 when the chart's hold is a best hold. */
  readonly optimal: Uint8Array;
  /** Per line: canonical hand IDs where the line picks a best hold (the hands a ladder can deal for it). */
  readonly dealable: readonly (readonly number[])[];
}

type ChartPick = ChartPlace & { readonly mask: number };
/**
 * The chart's pick on a deal, as in strategies.ts: the highest line with a hold in the hand, ties to the preferred hold.
 * Where the chart prints a hold is `chartNames`' to say; here for every category of the game at once, by label code.
 */
function chartPicker(list: StrategyList) {
  if (!list.forMemorization || list.tier === "Perfect") throw new Error("The ladder uses the Beginner, Intermediate or Expert chart.");
  if (list.lines.some(line => line.exceptions.length)) throw new Error("The ladder needs a chart without exceptions.");
  const context = getTrainingContext(list.analysisKey), data = context.getData(), hands = getCanonicalHands();
  const names = data.names[list.refinement], labels = data.labels[list.refinement], known = new Set(names);
  const missing = list.lines.flatMap(line => line.alternatives ?? [line.label]).find(label => !known.has(label));
  if (missing !== undefined) throw new Error(`Chart line "${missing}" is not a category of this game.`);
  const places = names.map(chartNames(list)), rankOf = Int32Array.from(places, place => place?.rank ?? -1);
  return {
    context, data, hands,
    /** The pick on canonical hand `h` among the lines after `line` (-1: the whole chart). Null: none in the hand. */
    pick(h: number, line = -1): ChartPick | null {
      let chosen = Infinity, chosenMask = -1;
      for (let mask = 0; mask < 32; mask++) {
        const index = h * 32 + mask, rank = rankOf[labels[index]];
        if (rank < 0 || line >= 0 && places[labels[index]]!.line <= line) continue;
        if (rank < chosen || rank === chosen && data.preferences[index] > data.preferences[h * 32 + chosenMask]) { chosen = rank; chosenMask = mask; }
      }
      return chosenMask < 0 ? null : { ...places[labels[h * 32 + chosenMask]]!, mask: chosenMask };
    },
  };
}

export function chartLineIndex(list: StrategyList): ChartLineIndex {
  const { context, data, hands, pick } = chartPicker(list);
  const line = new Int16Array(hands.length).fill(-1), at = new Uint16Array(hands.length), optimal = new Uint8Array(hands.length);
  const dealable: number[][] = list.lines.map(() => []);
  for (let h = 0; h < hands.length; h++) {
    const chosen = pick(h);
    if (!chosen) throw new Error("A strategy chart must end with drawing five.");
    line[h] = chosen.line;
    at[h] = Math.max(0, list.lines[chosen.line].alternatives?.indexOf(chosen.label) ?? 0);
    const best = context.analysis.perHand.get(hands[h].id)!.ev;
    if (Math.abs(best - data.evs[h * 32 + chosen.mask]) < 1e-10) { optimal[h] = 1; dealable[chosen.line].push(hands[h].id); }
  }
  return { line, at, optimal, dealable };
}

/** What a hold on a chart is worth, in credits at the chart's bet, over the deals where the chart picks it and it's a best play. */
export interface ChartHoldValue {
  /** The average deal's. */
  readonly typical: number;
  /** The middle 80% of deals: at most one in ten is worth less than `low`, and at most one in ten more than `high`. */
  readonly low: number;
  readonly high: number;
  /** Every deal is worth the same. */
  readonly always: boolean;
}
/** Per line, for each of its holds in the order printed: what it's worth, or null when no deal practices it. */
export function chartLineValues(list: StrategyList, index: ChartLineIndex): (ChartHoldValue | null)[][] {
  const { analysis } = getTrainingContext(list.analysisKey), hands = getCanonicalHands();
  const deals = list.lines.map(line => (line.alternatives ?? [line.label]).map((): { ev: number; weight: number }[] => []));
  hands.forEach((hand, h) => { if (index.optimal[h]) deals[index.line[h]][index.at[h]].push({ ev: analysis.perHand.get(hand.id)!.ev, weight: hand.weight }); });
  return deals.map(line => line.map(rows => {
    if (!rows.length) return null;
    rows.sort((a, b) => a.ev - b.ev);
    const total = rows.reduce((sum, row) => sum + row.weight, 0), least = rows[0].ev, always = rows[rows.length - 1].ev - least < 1e-9;
    if (always) return { typical: least, low: least, high: least, always };
    const below = (share: number) => { let sum = 0; return rows.find(row => (sum += row.weight) >= share * total)!.ev; };
    return { typical: rows.reduce((sum, row) => sum + row.ev * row.weight, 0) / total, low: below(.1), high: below(.9), always };
  }));
}

/** A hold in an example hand: the chart line it stands on, and the name that line gives it (one of its alternatives). */
export interface ChartExampleHold { readonly line: number; readonly label: string; readonly mask: number }
/** A chart line's example: a hand the ladder can deal for it, the chart's hold there, and a lower line's hold it beats. */
export interface ChartLineExample {
  readonly canonicalHandId: number;
  readonly hand: Hand;
  readonly hold: ChartExampleHold;
  /** What the chart would play in this hand without this line and the ones above it. Null: no lower line is in the hand. */
  readonly beats: ChartExampleHold | null;
}

/**
 * The example a ladder lesson shows for a line, the same one every time. It has the closest lower line that any of the
 * line's deals has (neighbors are the ones people mix up), worth less than the line's hold where a deal has that; then the
 * pair of holds that comes up most often there; then an ordinary deal of it (the middle one of the most common). Null: the
 * line has no deal to practice.
 */
export function chartLineExample(list: StrategyList, index: ChartLineIndex, line: number): ChartLineExample | null {
  const { data, hands, pick } = chartPicker(list);
  type Deal = { h: number; hold: ChartPick; beats: ChartPick | null };
  let closest = Infinity, deals: Deal[] = [];
  for (let h = 0; h < hands.length; h++) {
    if (index.line[h] !== line || !index.optimal[h]) continue;
    const hold = pick(h)!, beats = pick(h, line);
    // A tie says nothing about which hold is better, so it comes after every line the hold really beats.
    const tied = !!beats && data.evs[h * 32 + hold.mask] - data.evs[h * 32 + beats.mask] < 1e-10;
    const distance = beats ? beats.line + (tied ? list.lines.length : 0) : 2 * list.lines.length;
    if (distance < closest) { closest = distance; deals = []; }
    if (distance === closest) deals.push({ h, hold, beats });
  }
  if (!deals.length) return null;
  const often = new Map<string, number>(), pairOf = (deal: Deal) => `${deal.hold.rank}:${deal.beats?.rank}`;
  for (const deal of deals) often.set(pairOf(deal), (often.get(pairOf(deal)) ?? 0) + hands[deal.h].weight);
  const [pair] = [...often].reduce((most, item) => item[1] > most[1] ? item : most);
  const paired = deals.filter(deal => pairOf(deal) === pair), weight = Math.max(...paired.map(deal => hands[deal.h].weight));
  const ordinary = paired.filter(deal => hands[deal.h].weight === weight);
  const { h, hold, beats } = ordinary[ordinary.length >> 1];
  const named = ({ line, label, mask }: ChartPick) => ({ line, label, mask });
  return { canonicalHandId: hands[h].id, hand: hands[h].hand, hold: named(hold), beats: beats && named(beats) };
}

/**
 * A hand to practice a chart line: one of its deals, as often as it's really dealt, but never the lesson's example (the
 * same cards, or the same deal in other suits). Only a line with a single deal, such as a dealt royal, uses that deal again,
 * in other suits.
 */
export function ladderHand(list: StrategyList, index: ChartLineIndex, line: number, random: () => number): DrillHand {
  const ids = index.dealable[line] ?? [], example = chartLineExample(list, index, line);
  if (!example) throw new Error("No deal practices this chart line.");
  const others = ids.filter(id => id !== example.canonicalHandId);
  const deal = generateHand({ analysisKey: list.analysisKey, onlyIds: others.length ? others : ids, sampling: "real", random });
  if (others.length || deal.hand.some(card => !example.hand.includes(card))) return deal;
  // Moving every suit one along always changes the cards: they'd stay the same only if each rank had all four suits.
  return { ...deal, hand: deal.hand.map(card => (card & ~3) + ((card + 1) & 3)) as unknown as Hand };
}
