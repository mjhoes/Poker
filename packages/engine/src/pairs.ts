import { unpackHand } from "./canonical";
import { DRAW_COUNTS, fillFastCounts } from "./fast-solver";
import type { GameAnalysis } from "./game-analysis";
import { describeHoldUnchecked } from "./labels";
import { getSubsetTables } from "./subsets";

/**
 * A confusion pair: the right hold's category, and the category held instead. Its hands are the deals that can show the
 * mistake: the right hold is best, and some hold of the other category is there to choose and costs EV. The runner-up
 * alone would miss most of them (an inside straight is never the second-best hold to a low pair on 9/6 Jacks).
 */
export interface ConfusionPair { readonly correct: string; readonly confusedWith: string }

/** The tolerance decisions are graded with: a hold this close to the best is a best play too, never a mistake. */
const EPSILON = 1e-9;
/** Labels match exactly or by their base before "|". */
const matches = (label: string, target: string) => label === target || label.split("|")[0] === target;

/** Which deals belong to a table's confusion pairs, worked out one deal at a time and kept per pair once dealt from. */
export class PairHands {
  private byBest?: Map<string, number[]>;
  private readonly idsOf = new Map<string, readonly number[]>();
  /** A held set's category depends only on its ranks and whether it's one suit, so each is described once. */
  private readonly bases = new Map<number, string>();
  private readonly keys = new Int32Array(32);
  /** Per hold: its natural cards' suit, -1 with none, 4 when mixed. */
  private readonly suits = new Int8Array(32).fill(-1);
  constructor(private readonly analysis: GameAnalysis) {}

  /** Whether a deal (by canonical ID) is one of the pair's hands. */
  includes(id: number, pair: ConfusionPair): boolean {
    const row = this.analysis.perHand.get(id);
    return !!row && matches(row.bestLabel, pair.correct) && this.tempts(id, pair.confusedWith);
  }
  /** The pair's hands; empty when this table never deals it. */
  ids(pair: ConfusionPair): readonly number[] {
    const key = `${pair.correct}\t${pair.confusedWith}`;
    let ids = this.idsOf.get(key);
    if (!ids) this.idsOf.set(key, ids = this.candidates(pair).flatMap(list => list.filter(id => this.tempts(id, pair.confusedWith))));
    return ids;
  }
  /** Whether this table deals the pair at all (stops at its first hand). */
  exists(pair: ConfusionPair): boolean {
    return this.candidates(pair).some(list => list.some(id => this.tempts(id, pair.confusedWith)));
  }
  /** How many of the deals with this best hold and runner-up are the pair's hands. */
  share(pair: ConfusionPair, bestLabel: string, secondLabel: string): "all" | "some" | "none" {
    let inside = false, outside = false;
    if (matches(bestLabel, pair.correct)) for (const id of this.categories().get(bestLabel) ?? []) {
      if (this.analysis.perHand.get(id)!.secondLabel !== secondLabel) continue;
      if (this.tempts(id, pair.confusedWith)) inside = true; else outside = true;
      if (inside && outside) return "some";
    }
    return inside ? "all" : "none";
  }
  private categories() {
    if (this.byBest) return this.byBest;
    this.byBest = new Map();
    for (const [id, row] of this.analysis.perHand) {
      const ids = this.byBest.get(row.bestLabel);
      if (ids) ids.push(id); else this.byBest.set(row.bestLabel, [id]);
    }
    return this.byBest;
  }
  private candidates(pair: ConfusionPair) {
    return [...this.categories()].filter(([label]) => matches(label, pair.correct)).map(([, ids]) => ids);
  }
  /** Whether some hold of this category on a deal costs EV. */
  private tempts(id: number, label: string): boolean {
    const { familyId, perHand } = this.analysis, row = perHand.get(id)!, hand = unpackHand(id), base = label.split("|")[0];
    let evs: number[] | undefined;
    for (let mask = 0; mask < 32; mask++) {
      if (mask) {
        // Canonical hands are sorted, so adding a hold's highest card last gives equal ranks equal keys.
        const top = 31 - Math.clz32(mask), rest = mask ^ (1 << top), rank = hand[top] >> 2, suit = hand[top] & 3;
        this.keys[mask] = this.keys[rest] * 14 + rank + 1;
        this.suits[mask] = familyId === "deuces_wild" && rank === 0 ? this.suits[rest]
          : this.suits[rest] < 0 || this.suits[rest] === suit ? suit : 4;
      }
      if (mask === row.bestMask) continue;
      const key = this.keys[mask] * 2 + (this.suits[mask] === 4 ? 1 : 0);
      let found = this.bases.get(key);
      if (found === undefined) this.bases.set(key, found = describeHoldUnchecked(hand, mask, familyId).base);
      if (found !== base || label !== base && describeHoldUnchecked(hand, mask, familyId).label !== label) continue;
      // Only a tie for best needs the hold's own EV: without one, every hold but the best costs something.
      if (row.ev - row.secondEv > EPSILON || row.ev - (evs ??= this.evs(hand))[mask] > EPSILON) return true;
    }
    return false;
  }
  private evs(hand: readonly number[]) {
    const { valueVector, familyId } = this.analysis, tables = getSubsetTables(familyId);
    const counts = new Int32Array(32 * tables.width);
    fillFastCounts(hand, tables, counts);
    return Array.from(DRAW_COUNTS, (draws, mask) => {
      let sum = 0;
      for (let rank = 0; rank < tables.width; rank++) sum += counts[mask * tables.width + rank] * valueVector[rank];
      return sum / draws;
    });
  }
}

const cache = new WeakMap<GameAnalysis, PairHands>();
/** A table's pair hands, kept as long as its analysis is. */
export function pairHands(analysis: GameAnalysis): PairHands {
  let hands = cache.get(analysis);
  if (!hands) cache.set(analysis, hands = new PairHands(analysis));
  return hands;
}
