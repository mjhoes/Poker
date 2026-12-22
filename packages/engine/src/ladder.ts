import { getCanonicalHands } from "./canonical";
import { generateHand } from "./drills";
import { getTrainingContext } from "./training";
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
  /** Per canonical hand: 1 when the chart's hold is a best hold. */
  readonly optimal: Uint8Array;
  /** Per line: canonical hand IDs where the line picks a best hold (the hands a ladder can deal for it). */
  readonly dealable: readonly (readonly number[])[];
}

/**
 * The chart's pick on a deal, as in strategies.ts: the highest line with a hold in the hand, ties to the preferred hold.
 * Every hold the chart names has a rank (its place among all the chart's holds, line by line); `rankOf` is by label code.
 */
function chartPicker(list: StrategyList) {
  if (!list.forMemorization || list.tier === "Perfect") throw new Error("The ladder uses the Beginner, Intermediate or Expert chart.");
  if (list.lines.some(line => line.exceptions.length)) throw new Error("The ladder needs a chart without exceptions.");
  const context = getTrainingContext(list.analysisKey), data = context.getData(), hands = getCanonicalHands();
  const names = data.names[list.refinement], labels = data.labels[list.refinement];
  const codes = new Map(names.map((name, code) => [name, code]));
  const ranks = list.lines.flatMap((line, index) => (line.alternatives ?? [line.label]).map(label => ({ line: index, label })));
  const priority = new Int32Array(names.length).fill(-1);
  ranks.forEach(({ label }, rank) => {
    const code = codes.get(label);
    if (code === undefined) throw new Error(`Chart line "${label}" is not a category of this game.`);
    priority[code] = rank;
  });
  // A penalty chart's hold can match its own line and its generic one: the higher of the two counts.
  const rankOf = list.refinement < 2 ? priority : priority.map((own, code) => {
    const generic = priority[codes.get(names[code].split("|")[0]) ?? code];
    return own < 0 ? generic : generic < 0 ? own : Math.min(own, generic);
  });
  return {
    context, data, hands, ranks,
    /** The pick on canonical hand `h` among the holds ranked after `after` (-1: the whole chart). Null: none in the hand. */
    pick(h: number, after = -1): { rank: number; mask: number } | null {
      let chosen = Infinity, chosenMask = -1;
      for (let mask = 0; mask < 32; mask++) {
        const index = h * 32 + mask, rank = rankOf[labels[index]];
        if (rank < 0 || rank <= after) continue;
        if (rank < chosen || rank === chosen && data.preferences[index] > data.preferences[h * 32 + chosenMask]) { chosen = rank; chosenMask = mask; }
      }
      return chosenMask < 0 ? null : { rank: chosen, mask: chosenMask };
    },
  };
}

export function chartLineIndex(list: StrategyList): ChartLineIndex {
  const { context, data, hands, ranks, pick } = chartPicker(list);
  const line = new Int16Array(hands.length).fill(-1), optimal = new Uint8Array(hands.length);
  const dealable: number[][] = list.lines.map(() => []);
  for (let h = 0; h < hands.length; h++) {
    const chosen = pick(h);
    if (!chosen) throw new Error("A strategy chart must end with drawing five.");
    const group = ranks[chosen.rank].line;
    line[h] = group;
    const best = context.analysis.perHand.get(hands[h].id)!.ev;
    if (Math.abs(best - data.evs[h * 32 + chosen.mask]) < 1e-10) { optimal[h] = 1; dealable[group].push(hands[h].id); }
  }
  return { line, optimal, dealable };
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
  const { data, hands, ranks, pick } = chartPicker(list);
  let last = -1;
  ranks.forEach((item, rank) => { if (item.line === line) last = rank; });
  type Deal = { h: number; hold: { rank: number; mask: number }; beats: { rank: number; mask: number } | null };
  let closest = Infinity, deals: Deal[] = [];
  for (let h = 0; h < hands.length; h++) {
    if (index.line[h] !== line || !index.optimal[h]) continue;
    const hold = pick(h)!, beats = pick(h, last);
    // A tie says nothing about which hold is better, so it comes after every line the hold really beats.
    const tied = !!beats && data.evs[h * 32 + hold.mask] - data.evs[h * 32 + beats.mask] < 1e-10;
    const distance = beats ? ranks[beats.rank].line + (tied ? list.lines.length : 0) : 2 * list.lines.length;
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
  const named = (item: { rank: number; mask: number }) => ({ ...ranks[item.rank], mask: item.mask });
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
