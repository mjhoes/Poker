import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  analyzeHandFast, canonicalizeHand, chartLineExample, chartLineIndex, clearTrainingCache, describeHold, ladderHand, refinementKey, registerTrainingAnalysis, strategyChoice,
} from "@perfect-draw/engine";
import type { ChartExampleHold, StrategyList } from "@perfect-draw/engine";
import { analysisKey, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { loadPrecomputedAnalysis, loadPrecomputedManifest } from "@perfect-draw/precomputed";
import { ALTERNATIVES_JOIN, chartLineStart, chartLineText, citedLineText } from "../src/training/chart-text";
import { maskIndexes } from "../src/table/cards";

/*
 * The Strategy Ladder's lessons over every line of every built-in table's three charts, checked with the hand analyzer's
 * own chart lookup (`strategyChoice`) and each hold's own category, not with the code that chose the example.
 */
const assets = fileURLToPath(new URL("../../../packages/precomputed/assets/", import.meta.url));
const fromDisk = (async (url: string) => new Response(await readFile(assets + url.split("/").pop()))) as unknown as typeof fetch;
const TIERS = ["Beginner", "Intermediate", "Expert"] as const;
let loaded: { id: string; analysis: Awaited<ReturnType<typeof loadPrecomputedAnalysis>> } | undefined;
async function load(paytableId: string) {
  if (loaded?.id === paytableId) return loaded.analysis;
  const analysis = await loadPrecomputedAnalysis(paytableId, await loadPrecomputedManifest({ fetch: fromDisk }), { fetch: fromDisk });
  const key = analysisKey(analysis.familyId, analysis.valueVector, analysis.betCoins);
  clearTrainingCache(); // one table at a time: each is large
  registerTrainingAnalysis(key, analysis);
  loaded = { id: paytableId, analysis };
  return analysis;
}
const seeded = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const RANKS = "23456789TJQKA";
/** The line a hold stands on: the first one naming its category, or on a penalty chart its category without the penalties. */
function lineOf(list: StrategyList, hand: readonly number[], mask: number) {
  const pattern = describeHold(hand, mask, list.familyId), names = [refinementKey(pattern, list.refinement), pattern.base];
  const at = list.lines.findIndex(line => (line.alternatives ?? [line.label]).some(label => names.includes(label)));
  return at < 0 ? null : at;
}
/** The cards the words promise: "4 to a …" is four cards, one suit unless it's a straight; "Unsuited KQ" and "Single Ace" are those ranks; pairs, trips and quads match. */
function expectWordsToFit(words: string, hand: readonly number[], hold: ChartExampleHold, wild: boolean) {
  const cards = maskIndexes(hold.mask).map(at => hand[at]), natural = cards.filter(card => !wild || card >> 2 !== 0);
  const ranks = natural.map(card => RANKS[card >> 2]).sort((a, b) => RANKS.indexOf(b) - RANKS.indexOf(a)).join("");
  const suited = new Set(natural.map(card => card & 3)).size <= 1;
  const draw = words.match(/^([234]) to an? (.*?)(?: \(|$)/);
  if (draw) {
    expect(cards, words).toHaveLength(Number(draw[1]));
    expect(suited, words).toBe(/Flush/.test(draw[2]));
  }
  const royal = words.match(/^2 to a Royal Flush \((\w+)–(\w+)/);
  if (royal) expect(ranks).toBe(royal.slice(1).map(name => name === "Ten" ? "T" : name[0]).join(""));
  const unsuited = words.match(/^Unsuited (\w+)/);
  if (unsuited) { expect(ranks).toBe(unsuited[1]); expect(suited).toBe(false); }
  const single = words.match(/^Single (\w)/);
  if (single) expect(ranks).toBe(single[1]);
  const of = /^(High pair|Low pair|Pair)/.test(words) ? 2 : /^Three (?!deuces)/.test(words) ? 3 : /^Four (?!deuces)/.test(words) ? 4 : /^Five/.test(words) ? 5 : 0;
  if (of) expect(Math.max(...[...ranks].map(rank => ranks.split(rank).length - 1)) + cards.length - natural.length, words).toBe(of);
  const high = words.match(/(\d) high cards?/);
  if (high) expect([...ranks].filter(rank => "JQKA".includes(rank)), words).toHaveLength(Number(high[1]));
  const deuces = words.match(/(no deuces|one deuce|\d deuces) held/);
  if (deuces) expect(cards.length - natural.length, words).toBe({ "no deuces": 0, "one deuce": 1 }[deuces[1]] ?? Number(deuces[1][0]));
  if (/^Discard/.test(words)) expect(cards).toHaveLength(0);
}

describe("ladder lessons", () => {
  afterAll(() => clearTrainingCache());
  for (const table of PAY_TABLE_LIBRARY) it(`teaches every line it can deal, truthfully (${table.slug})`, async () => {
    const analysis = await load(table.id);
    for (const tier of TIERS) {
      const list = analysis.strategyLists.find(item => item.tier === tier)!, index = chartLineIndex(list);
      const lines = list.lines.map((line, at) => ({ line, at, ids: new Set(index.dealable[at]) }));
      for (const { line, at, ids } of lines) {
        const example = chartLineExample(list, index, at), where = `${tier} line ${at + 1}`;
        if (!ids.size) { expect(example, where).toBeNull(); continue; }
        const { hand, hold, beats, canonicalHandId } = example!;
        // A deal the ladder can deal for this line; the chart picks this hold on it, and no hold is worth more.
        expect(ids.has(canonicalHandId), where).toBe(true);
        expect(canonicalizeHand(hand).id).toBe(canonicalHandId);
        const solved = analyzeHandFast(hand, analysis.valueVector, analysis.familyId), ev = (mask: number) => solved.results.find(row => row.mask === mask)!.ev;
        expect(strategyChoice(solved, list), where).toMatchObject({ line: at, mask: hold.mask });
        expect(ev(hold.mask), where).toBeCloseTo(solved.best.ev, 9);
        expect(hold.line).toBe(at);
        // The words: the hold is one of the line's own, and names the cards held.
        const { hold: words, whole } = citedLineText({ lineLabel: line.label, label: hold.label, familyId: analysis.familyId });
        const text = { label: line.label, ...(line.alternatives && { alternatives: [...line.alternatives] }) };
        expect(line.alternatives ?? [line.label]).toContain(hold.label);
        expect(whole ?? words).toBe(chartLineText(text, analysis.familyId));
        // A long line is cut between holds, says so where it leaves some out, and always shows the example's hold.
        const start = chartLineStart(text, analysis.familyId, hold.label);
        if (!line.alternatives || whole!.length <= 200) expect(start, where).toBeNull();
        if (start) {
          const holds = line.alternatives!.map(label => citedLineText({ lineLabel: label, label, familyId: analysis.familyId }).hold);
          const [first, later, ...rest] = start.replace(/…$/, "").split(", … else "), shown = first.split(ALTERNATIVES_JOIN), last = holds.length - 1;
          expect(shown, where).toEqual(holds.slice(0, shown.length));
          expect(rest).toEqual([]);
          if (later) expect(holds.indexOf(later), where).toBeGreaterThan(shown.length);
          expect(later ?? (shown.includes(words) ? words : null), where).toBe(words);
          expect(start.endsWith("…"), where).toBe((later ?? shown.at(-1)) !== holds[last]);
          expect(shown.length, where).toBeLessThan(holds.length);
          expect(start.length, where).toBeLessThan(whole!.length);
        }
        const wild = analysis.familyId === "deuces_wild";
        expectWordsToFit(words, hand, hold, wild);
        // What it beats: a hold in this hand, on the closest lower line the hand has, and really worth less.
        const lower = Array.from({ length: 32 }, (_, mask) => lineOf(list, hand, mask)).filter((other): other is number => other !== null && other > at);
        if (at === list.lines.length - 1) { expect(beats, where).toBeNull(); expect(lower).toEqual([]); continue; }
        expect(beats, where).not.toBeNull();
        expect(beats!.line, where).toBe(Math.min(...lower));
        expect(lineOf(list, hand, beats!.mask), where).toBe(beats!.line);
        expect(list.lines[beats!.line].alternatives ?? [list.lines[beats!.line].label]).toContain(beats!.label);
        expectWordsToFit(citedLineText({ lineLabel: list.lines[beats!.line].label, label: beats!.label, familyId: analysis.familyId }).hold, hand, beats!, wild);
        expect(ev(beats!.mask), where).toBeLessThan(ev(hold.mask));
      }
    }
  }, 120_000);

  it("shows the same, ordinary example every time, and never deals it", async () => {
    const analysis = await load(PAY_TABLE_LIBRARY.find(table => table.slug === "jacks-or-better-9-6")!.id);
    const list = analysis.strategyLists.find(item => item.tier === "Beginner")!, index = chartLineIndex(list);
    // Line 5, 4 to a Flush, against its neighbor line 6, a low pair: 3♣ 5♣ 5♦ 7♣ J♣.
    const flush = chartLineExample(list, index, 4)!;
    expect(chartLineExample(list, index, 4)).toEqual(flush);
    expect(flush).toMatchObject({ hold: { line: 4, label: "4FL" }, beats: { line: 5, label: "LP" } });
    const random = seeded();
    for (const line of [0, 4, 14]) {
      const { canonicalHandId } = chartLineExample(list, index, line)!;
      for (let deal = 0; deal < 60; deal++) {
        const { hand } = ladderHand(list, index, line, random), id = canonicalizeHand(hand).id;
        expect(id).not.toBe(canonicalHandId);
        expect(index.dealable[line]).toContain(id);
      }
    }
    // Every deal but the example can come up: with its best hold where the cards now are.
    const top = new Set<number>();
    for (let deal = 0; deal < 4000 && top.size < index.dealable[0].length - 1; deal++) top.add(canonicalizeHand(ladderHand(list, index, 0, random).hand).id);
    expect(top.size).toBe(index.dealable[0].length - 1);
  }, 120_000);

  it("a line with a single deal, a dealt royal, uses it in other suits than the example", async () => {
    const analysis = await load(PAY_TABLE_LIBRARY.find(table => table.slug === "jacks-or-better-9-6")!.id);
    const list = analysis.strategyLists.find(item => item.tier === "Intermediate")!, index = chartLineIndex(list), random = seeded(3);
    expect(index.dealable[0]).toHaveLength(1);
    const example = chartLineExample(list, index, 0)!, suits = new Set<number>();
    for (let deal = 0; deal < 40; deal++) {
      const { hand, bestMask } = ladderHand(list, index, 0, random);
      expect(new Set(hand.map(card => card & 3)).size).toBe(1);
      expect(bestMask).toBe(31);
      suits.add(hand[0] & 3);
    }
    expect(suits.has(example.hand[0] & 3)).toBe(false);
    expect(suits.size).toBe(3);
    expect(() => ladderHand(list, index, 43, random)).toThrow("No deal"); // King–Ten never picks a best hold here
  }, 120_000);
});
