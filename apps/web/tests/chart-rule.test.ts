import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeHandFast, clearTrainingCache, describeHold, parseHand, refinementKey, registerTrainingAnalysis, strategyChoice } from "@perfect-draw/engine";
import type { Card, Hand, HandAnalysis, StrategyList } from "@perfect-draw/engine";
import { analysisKey, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { loadPrecomputedAnalysis, loadPrecomputedManifest } from "@perfect-draw/precomputed";
import { chartRuleText } from "../src/table/chart-rule";
import { gradeLabel, namesApart, shortHoldName } from "../src/table/hold-names";
import type { LadderTier } from "../src/worker/engine-api";

/*
 * The chart rule after a miss, against the engine on real deals with the real charts of every library table. What each
 * sentence claims is worked out again here from strategyChoice, the lines themselves and the holds' values, not from the
 * code that wrote it.
 */
const assets = fileURLToPath(new URL("../../../packages/precomputed/assets/", import.meta.url));
const fromDisk = (async (url: string) => new Response(await readFile(assets + url.split("/").pop()))) as unknown as typeof fetch;
const TIERS = ["Beginner", "Intermediate", "Expert"] as const;
async function load(slug: string) {
  const analysis = await loadPrecomputedAnalysis(slug, await loadPrecomputedManifest({ fetch: fromDisk }), { fetch: fromDisk });
  const key = analysisKey(analysis.familyId, analysis.valueVector, analysis.betCoins);
  registerTrainingAnalysis(key, analysis);
  return { key, analysis, charts: analysis.strategyLists.filter(list => list.forMemorization) };
}
function deals(seed: number, count: number): Hand[] {
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  return Array.from({ length: count }, () => {
    const deck = Array.from({ length: 52 }, (_, card) => card);
    for (let i = 0; i < 5; i++) { const j = i + Math.floor(random() * (52 - i)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    return deck.slice(0, 5) as unknown as Hand;
  });
}
const rule = (hand: HandAnalysis, held: number, charts: readonly StrategyList[], tier: LadderTier, chartName?: string) =>
  chartRuleText({ hand: hand.hand, familyId: hand.familyId, results: hand.results, best: hand.best, held, charts, tier, chartName });
const value = (hand: HandAnalysis, mask: number) => hand.results.find(row => row.mask === mask)!.ev;
const miss = (hand: HandAnalysis, mask: number) => hand.best.ev - value(hand, mask) > 1e-9;

/** Every line that prints a hold's name, by the charts' own naming: 1-based, top first, with its place on the line. */
function printedAt(cards: readonly Card[], mask: number, list: StrategyList) {
  const pattern = describeHold(cards, mask, list.familyId);
  const names = [refinementKey(pattern, list.refinement), ...list.refinement === 2 ? [pattern.base] : []];
  return list.lines.flatMap((line, index) => (line.alternatives ?? [line.label])
    .map((label, at) => ({ line: index + 1, at, label })).filter(({ label }) => names.includes(label)))[0] ?? null;
}
const cardText = (cards: readonly Card[], mask: number) => cards.filter((_, i) => mask & 1 << i)
  .map(card => `${["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"][card >> 2]}${"♣♦♥♠"[card & 3]}`).join(" ") || "Drawing five";
const bits = (mask: number) => [0, 1, 2, 3, 4].filter(i => mask & 1 << i).length;

type Kind = "line" | "order" | "alone" | "tie" | "off" | "expert has it" | "expert misses it" | "uncovered";
/** Checks one sentence against the hand and the chart, and says which case it is. */
function check(text: string, hand: HandAnalysis, held: number, charts: readonly StrategyList[], tier: LadderTier): Kind {
  const list = charts.find(chart => chart.tier === tier)!, cards = hand.hand;
  const pick = strategyChoice(hand, list), right = !miss(hand, pick.mask);
  const at = printedAt(cards, pick.mask, list)!, mine = printedAt(cards, held, list);
  expect(at.line).toBe(pick.line! + 1);
  const named = (label: string, name: string) => // the short name, or that with only details the label really has
    name === shortHoldName(label, hand.familyId) || name.startsWith(shortHoldName(label, hand.familyId) + " (") &&
      name.match(/ \(([^()]*)\)$/)![1].split("; ").every(detail => gradeLabel(label, hand.familyId).includes(detail));
  let body = text;
  const same = body.match(/ ([^.:]+)(?: is|,) worth the same as the best hold shown\.$/);
  if (same) {
    body = body.includes(", worth") ? body.replace(", worth the same as the best hold shown", "") : body.slice(0, same.index);
    const equal = [pick.mask, strategyChoice(hand, charts.find(chart => chart.tier === "Expert")!).mask].find(mask => cardText(cards, mask) === same[1]);
    expect(equal).toBeDefined(); expect(equal).not.toBe(hand.best.mask); expect(miss(hand, equal!)).toBe(false);
  }
  let match: RegExpMatchArray | null;
  if (right) {
    expect(body).toMatch(/^Your chart: line \d+/); expect(body).not.toMatch(/exception|Expert/);
    // Only the chart's own line is given as the rule, and it is worth the best.
    expect(Number(body.match(/^Your chart: line (\d+)/)![1])).toBe(at.line);
    const shown = pick.mask === hand.best.mask || shortHoldName(at.label, hand.familyId) === shortHoldName(hand.best.label, hand.familyId);
    expect(shown || !!same).toBe(true); // never a different hold beside "Best" without saying they're worth the same
  }
  if ((match = body.match(/^Your chart: line (\d+), (.+), comes before line (\d+), (.+)\.$/))) {
    expect(right).toBe(true); expect(mine!.line).toBe(Number(match[3])); expect(at.line).toBeLessThan(mine!.line);
    expect(named(at.label, match[2])).toBe(true); expect(named(mine!.label, match[4])).toBe(true); expect(match[2]).not.toBe(match[4]);
    return "line";
  }
  if ((match = body.match(/^Your chart: line \d+ lists (.+) before (.+)\.$/))) {
    expect(right).toBe(true); expect(mine!.line).toBe(at.line); expect(at.at).toBeLessThan(mine!.at);
    expect(named(at.label, match[1])).toBe(true); expect(named(mine!.label, match[2])).toBe(true); expect(match[1]).not.toBe(match[2]);
    return "order";
  }
  if ((match = body.match(/^Your chart: line \d+, (.+)\. Hold (the pair|that card|those (?:two|three|four) cards) alone\.$/))) {
    expect(right).toBe(true); expect(named(at.label, match[1])).toBe(true);
    expect(held & pick.mask).toBe(pick.mask); expect(bits(held)).toBeGreaterThan(bits(pick.mask));
    expect(mine === null || mine.label === at.label).toBe(true); // nothing the chart lists lower down goes unmentioned
    const count = bits(pick.mask), ranks = cards.filter((_, i) => pick.mask & 1 << i).map(card => card >> 2);
    expect(match[2]).toBe(count === 2 && ranks[0] === ranks[1] && !(hand.familyId === "deuces_wild" && ranks[0] === 0) ? "the pair" : ["", "that card", "those two cards", "those three cards", "those four cards"][count]);
    return "alone";
  }
  if ((match = body.match(/^Your chart: line \d+, (.+), fits more than one hold here\. It takes the one with fewer cards: (.+)\.$/))) {
    expect(right).toBe(true); expect(mine!.label).toBe(at.label); expect(named(at.label, match[1])).toBe(true);
    expect(match[2]).toBe(cardText(cards, pick.mask)); expect(!!same).toBe(pick.mask !== hand.best.mask); expect(bits(pick.mask)).toBeLessThan(bits(held));
    return "tie";
  }
  if ((match = body.match(/^Your chart: line \d+, (.+)\. Your hold isn't on the chart\.$/))) {
    expect(right).toBe(true); expect(mine).toBeNull(); expect(named(at.label, match[1])).toBe(true);
    return "off";
  }
  // Everything else says the chart is wrong here, and only then.
  expect(right).toBe(false);
  match = body.match(/^(You followed your chart: |This hand is an exception to your chart, which says )line (\d+), (.+?)(\. But this hand is an exception)?(\. The Expert chart has it: line (\d+), (.+)| it doesn't cover|\. The Expert chart misses it too)?\.$/);
  expect(match, text).not.toBeNull();
  const [, opening, number, name, , ending = "", expertLine, expertName] = match!;
  expect(Number(number)).toBe(at.line); expect(named(at.label, name)).toBe(true);
  const followed = opening.startsWith("You");
  if (held === pick.mask) expect(followed).toBe(true);
  if (followed) { expect(mine!.label).toBe(at.label); expect(value(hand, held)).toBeCloseTo(value(hand, pick.mask), 9); }
  if (tier === "Expert") { expect(ending).toBe(followed ? " it doesn't cover" : ""); return "uncovered"; }
  const list3 = charts.find(chart => chart.tier === "Expert")!, expert = strategyChoice(hand, list3);
  if (miss(hand, expert.mask)) { expect(ending).toBe(". The Expert chart misses it too"); return "expert misses it"; }
  expect(Number(expertLine)).toBe(expert.line! + 1); expect(named(printedAt(cards, expert.mask, list3)!.label, expertName)).toBe(true);
  return "expert has it";
}

describe("the chart rule after a miss", () => {
  const seen = new Map<Kind, number>();
  for (const { slug } of PAY_TABLE_LIBRARY) it(`is true for every hold of real deals on every chart (${slug})`, async () => {
    const { key, analysis, charts } = await load(slug);
    // A tie on a miss needs two pairs of different ranks outside two pair, which only Deuces Wild has: deal some.
    const dealt = [...deals(20261222, 120), ...["2c 2d 2h 4s 6s", "3c 3d 4h 5c 5s", "3c 3d 4c Jc Jh", "2c 2d 7h Kh Ah", "9d Jc Qd Kh As"].map(text => parseHand(text))];
    let checked = 0;
    for (const cards of dealt) {
      const hand = analyzeHandFast(cards, analysis.valueVector, analysis.familyId);
      for (const tier of TIERS) for (let held = 0; held < 32; held++) {
        if (!miss(hand, held)) continue;
        const text = rule(hand, held, charts, tier);
        expect(text, `${cards} held ${held} on ${tier}`).not.toBeNull();
        const kind = check(text!, hand, held, charts, tier);
        seen.set(kind, (seen.get(kind) ?? 0) + 1); checked++;
      }
    }
    expect(checked).toBeGreaterThan(10_000);
    clearTrainingCache(key);
  }, 120_000);
  it("met every case above", () => {
    expect([...seen.keys()].sort()).toEqual(["alone", "expert has it", "expert misses it", "line", "off", "order", "tie", "uncovered"]);
  });

  it("words each case for a casual player", async () => {
    const { analysis, charts } = await load("jacks-or-better-8-5");
    const say = (cards: string, held: number, tier: LadderTier = "Beginner", chartName?: string) =>
      rule(analyzeHandFast(parseHand(cards), analysis.valueVector, analysis.familyId), held, charts, tier, chartName);
    expect(say("9h 9c 4h 6h Kh", 0b00011)).toBe("Your chart: line 5, 4 to a Flush, comes before line 6, Low pair.");
    expect(say("7c 7d Ks 4h 2c", 0b00111)).toBe("Your chart: line 6, Low pair. Hold the pair alone.");
    expect(say("9h 9c 4h 6h Kh", 0b00011, "Expert", "the ladder's Expert chart")).toBe("The ladder's Expert chart: line 15, 4 to a Flush, comes before line 17, Low pair.");
    // No chart of that name, or none at all: nothing, never a guess.
    expect(chartRuleText({ hand: parseHand("7c 7d Ks 4h 2c"), familyId: "jacks_or_better", results: [], best: { mask: 3, label: "LP", ev: 1 }, held: 7, charts: [], tier: "Beginner" })).toBeNull();
  }, 120_000);

  it("tells two holds of one short name apart by the details that differ", () => {
    expect(namesApart("4ST_inside_h4", "4ST_inside_h3", "jacks_or_better")).toEqual(["4 to an Inside Straight (4 high cards)", "4 to an Inside Straight (3 high cards)"]);
    expect(namesApart("D0_4ST_g0_w2_d0", "D0_4ST_g1_w1_d0", "deuces_wild")).toEqual(["4 to a Straight (0 gaps; 2 straight patterns)", "4 to a Straight (1 gap; 1 straight pattern)"]);
    expect(namesApart("2RF_QJ|pen:none", "2RF_QJ", "jacks_or_better")).toEqual(["2 to a Royal (Q–J) (no penalty cards)", "2 to a Royal (Q–J)"]);
    expect(namesApart("4FL", "LP", "jacks_or_better")).toEqual(["4 to a Flush", "Low pair"]);
  });
});
