import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeGame, analyzeHandFast, clearEvaluatorCache, clearSubsetCache, clearTrainingCache, describeHold, generateStrategyList, parseHand, refinementKey, registerTrainingAnalysis, standardVariant, strategyChoice } from "@perfect-draw/engine";
import type { Card, GameAnalysis, Hand, HandAnalysis, StrategyList } from "@perfect-draw/engine";
import { analysisKey, getLibraryPayTable, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { loadPrecomputedAnalysis, loadPrecomputedCharts, loadPrecomputedManifest } from "@perfect-draw/precomputed";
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
  // The app reads the small charts file; it has to hold the very charts of the full analysis.
  const charts = await loadPrecomputedCharts(slug, { fetch: fromDisk });
  expect(charts).toEqual(analysis.strategyLists.filter(list => list.forMemorization));
  return { key, analysis, charts };
}
/** A table entered by hand, a built-in one with other pays per coin: its charts are built here, as on the player's device. */
function build(slug: string, perCoin: Record<string, number>) {
  const { familyId, pays } = getLibraryPayTable(slug);
  const own = Object.fromEntries(Object.entries(perCoin).map(([rank, pay]) => [rank, [1, 2, 3, 4, 5].map(coins => coins * pay)]));
  const vector = standardVariant.valueVector({ familyId, pays: { ...pays, ...own } } as unknown as Parameters<typeof standardVariant.valueVector>[0], 5, {});
  const analysis = analyzeGame(familyId, vector, undefined, { betCoins: 5 }), key = analysisKey(familyId, vector, 5);
  registerTrainingAnalysis(key, analysis);
  return { key, analysis, charts: TIERS.map(tier => generateStrategyList(key, tier)) };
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

type Kind = "line" | "order" | "alone" | "alone (twin)" | "cards" | "off" | "expert has it" | "expert misses it" | "uncovered";
/** Checks one sentence against the hand and the chart, and says which case it is. */
function check(text: string, hand: HandAnalysis, held: number, charts: readonly StrategyList[], tier: LadderTier): Kind {
  const list = charts.find(chart => chart.tier === tier)!, cards = hand.hand;
  const pick = strategyChoice(hand, list), right = !miss(hand, pick.mask);
  const at = printedAt(cards, pick.mask, list)!, mine = printedAt(cards, held, list);
  expect(at.line).toBe(pick.line! + 1);
  const named = (label: string, name: string) => // the short name, or that with only details the label really has
    name === shortHoldName(label, hand.familyId) || name.startsWith(shortHoldName(label, hand.familyId) + " (") &&
      name.match(/ \(([^()]*)\)$/)![1].split("; ").every(detail => gradeLabel(label, hand.familyId).includes(detail));
  // Holds of the chart line's own name: inside the one played, or that one itself. They needn't be worth the same.
  const ownName = (mask: number) => printedAt(cards, mask, list)?.label === at.label;
  const inside = Array.from({ length: 31 }, (_, i) => i + 1).filter(mask => mask !== held && (held & mask) === mask && ownName(mask));
  const twins = inside.length ? inside : ownName(held) ? [held] : [], alone = inside.filter(mask => !miss(hand, mask));
  const worthPick = (mask: number) => Math.abs(value(hand, mask) - value(hand, pick.mask)) < 1e-9;
  let body = text;
  const same = body.match(/ ([^.:]+) is worth the same as the best hold shown\.$/);
  if (same) {
    body = body.slice(0, same.index);
    const equal = [pick.mask, ...alone, strategyChoice(hand, charts.find(chart => chart.tier === "Expert")!).mask].find(mask => cardText(cards, mask) === same[1]);
    expect(equal).toBeDefined(); expect(equal).not.toBe(hand.best.mask); expect(miss(hand, equal!)).toBe(false);
  }
  let match: RegExpMatchArray | null;
  if (right) {
    expect(body).toMatch(/^Your chart: line \d+/); expect(body).not.toMatch(/wrong|Expert/);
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
    // The cards to hold alone are in the player's hold, are worth the best, and are named when the verdict shows others.
    const said = alone.find(mask => same ? cardText(cards, mask) === same[1] : mask === hand.best.mask)!;
    expect(said, text).toBeDefined(); expect(said === hand.best.mask).toBe(!same);
    expect(mine === null || mine.label === at.label).toBe(true); // nothing the chart lists lower down goes unmentioned
    const count = bits(said), ranks = cards.filter((_, i) => said & 1 << i).map(card => card >> 2);
    expect(match[2]).toBe(count === 2 && ranks[0] === ranks[1] && !(hand.familyId === "deuces_wild" && ranks[0] === 0) ? "the pair" : ["", "that card", "those two cards", "those three cards", "those four cards"][count]);
    return said === pick.mask ? "alone" : "alone (twin)";
  }
  if ((match = body.match(/^Your chart: line \d+, (.+)\. Here that means (.+)\.$/))) {
    // The player has a hold of that name, but one worth less than the chart's: the chart's own cards are named.
    expect(right).toBe(true); expect(named(at.label, match[1])).toBe(true); expect(match[2]).toBe(cardText(cards, pick.mask));
    expect(twins.some(mask => miss(hand, mask))).toBe(true); expect(held & pick.mask).not.toBe(pick.mask); expect(!!same).toBe(pick.mask !== hand.best.mask);
    return "cards";
  }
  if ((match = body.match(/^Your chart: line \d+, (.+)\. Your hold isn't on the chart\.$/))) {
    expect(right).toBe(true); expect(mine).toBeNull(); expect(inside).toEqual([]); expect(named(at.label, match[1])).toBe(true);
    return "off";
  }
  // Everything else says the chart is wrong here, and only then.
  expect(right).toBe(false);
  match = body.match(/^(?:You followed your chart \(line (\d+), (.+)\), but it's wrong for this hand\.|Your chart is wrong for this hand: it says line (\d+), (.+?)\.(?: Here that means ([^.]+)\.)?)(?: (Expert is wrong here too\.|Expert line (\d+) is right: (.+)\.))?$/);
  expect(match, text).not.toBeNull();
  const [, mineLine, mineName, saysLine, saysName, means, ending, expertLine, expertName] = match!;
  expect(Number(mineLine ?? saysLine)).toBe(at.line); expect(named(at.label, mineName ?? saysName)).toBe(true);
  const followed = mineLine !== undefined;
  expect(followed).toBe(ownName(held) && !inside.length && worthPick(held));
  if (followed) expect(value(hand, held)).toBeCloseTo(value(hand, pick.mask), 9);
  // Its cards are named when a hold of the same name is the best one here, or is what was played and worth something else.
  if (means) { expect(means).toBe(cardText(cards, pick.mask)); expect(ownName(hand.best.mask) || twins.some(mask => !worthPick(mask))).toBe(true); }
  else if (!followed) expect(ownName(hand.best.mask) && bits(hand.best.mask) === bits(pick.mask) || twins.length > 0 && !twins.some(worthPick)).toBe(false);
  if (means) seen.add("wrong chart, cards named");
  if (tier === "Expert") { expect(ending).toBeUndefined(); return "uncovered"; }
  const list3 = charts.find(chart => chart.tier === "Expert")!, expert = strategyChoice(hand, list3);
  if (miss(hand, expert.mask)) { expect(ending).toBe("Expert is wrong here too."); return "expert misses it"; }
  expect(Number(expertLine)).toBe(expert.line! + 1); expect(named(printedAt(cards, expert.mask, list3)!.label, expertName)).toBe(true);
  return "expert has it";
}

/** The cases met: every one has to be. */
const seen = new Set<Kind | "wrong chart, cards named">();
/** Each hold of each hand on each chart: a true sentence for every miss, and none for a hold that isn't one. */
function checkAll(dealt: readonly Hand[], { analysis, charts }: { analysis: GameAnalysis; charts: readonly StrategyList[] }) {
  let checked = 0;
  for (const cards of dealt) {
    const hand = analyzeHandFast(cards, analysis.valueVector, analysis.familyId);
    for (const tier of TIERS) for (let held = 0; held < 32; held++) {
      const text = rule(hand, held, charts, tier);
      if (!miss(hand, held)) { expect(text).toBeNull(); continue; }
      expect(text, `${cards} held ${held} on ${tier}`).toBeTruthy();
      seen.add(check(text!, hand, held, charts, tier)); checked++;
    }
  }
  return checked;
}

describe("the chart rule after a miss", () => {
  for (const { slug } of PAY_TABLE_LIBRARY) it(`is true for every hold of real deals on every chart (${slug})`, async () => {
    const { key, analysis, charts } = await load(slug);
    // Two pairs aren't two pair in Deuces Wild, so a kept card can go with the pair the chart doesn't pick: deal some.
    const dealt = [...deals(20261222, 120), ...["2c 2d 2h 4s 6s", "3c 3d 4h 5c 5s", "3c 3d 4c Jc Jh", "2c 2d 7h Kh Ah", "9d Jc Qd Kh As"].map(text => parseHand(text))];
    expect(checkAll(dealt, { analysis, charts })).toBeGreaterThan(10_000);
    clearTrainingCache(key);
  }, 120_000);
  // Tables entered by hand, where two holds of one name can be worth different amounts. The hands listed are ones where they are.
  for (const [slug, pays, hands] of [
    ["double-bonus-10-7", { STRAIGHT_FLUSH: 80 }, ["2c 4d 5d 9h Th"]],
    ["bonus-poker-8-5", { FLUSH: 10 }, [[4, 13, 17, 26, 30]]],
    ["deuces-wild-full-pay", { STRAIGHT_FLUSH: 20 }, [[0, 8, 20, 25, 32], [0, 8, 20, 32, 37], [4, 8, 12, 16, 29], [4, 8, 20, 24, 25], [8, 9, 16, 20, 28], [16, 24, 28, 33, 36], [16, 24, 28, 36, 37]]],
  ] as [string, Record<string, number>, (string | number[])[]][]) it(`is true on a table entered by hand (${slug}, ${Object.entries(pays).join()})`, () => {
    const table = build(slug, pays);
    checkAll([...hands.map(cards => typeof cards === "string" ? parseHand(cards) : cards as unknown as Hand), ...deals(5, 60)], table);
    if (slug === "double-bonus-10-7") {
      const hand = analyzeHandFast(parseHand("2c 4d 5d 9h Th"), table.analysis.valueVector, table.analysis.familyId);
      for (const held of [0b00110, 0b00111]) expect(rule(hand, held, table.charts, "Intermediate")).toBe("Your chart: line 62, 2 to a Straight Flush. Here that means 9♥ 10♥.");
    }
    clearTrainingCache(table.key); clearSubsetCache(); clearEvaluatorCache();
  }, 180_000);
  it("met every case above", () => {
    expect([...seen].sort()).toEqual(["alone", "alone (twin)", "cards", "expert has it", "expert misses it", "line", "off", "order", "uncovered", "wrong chart, cards named"]);
  });

  it("words each case for a casual player", async () => {
    const { analysis, charts } = await load("jacks-or-better-8-5");
    const say = (cards: string, held: number, tier: LadderTier = "Beginner", chartName?: string) =>
      rule(analyzeHandFast(parseHand(cards), analysis.valueVector, analysis.familyId), held, charts, tier, chartName);
    expect(say("9h 9c 4h 6h Kh", 0b00011)).toBe("Your chart: line 5, 4 to a Flush, comes before line 6, Low pair.");
    expect(say("7c 7d Ks 4h 2c", 0b00111)).toBe("Your chart: line 6, Low pair. Hold the pair alone.");
    expect(say("9h 9c 4h 6h Kh", 0b00011, "Expert", "the ladder's Expert chart")).toBe("The ladder's Expert chart: line 15, 4 to a Flush, comes before line 17, Low pair.");
    expect(say("Td Jd 2d Ah 4s", 0b01010)).toBe("You followed your chart (line 12, Unsuited AJ), but it's wrong for this hand. Expert line 43 is right: 2 to a Royal (J–10).");
    expect(say("4c Kc 9s Tc 5s", 0b01011)).toBe("Your chart is wrong for this hand: it says line 13, 2 to a Royal (K–10). Expert is wrong here too.");
    expect(say("4c Kc 9s Tc 5s", 0b01011, "Expert")).toBe("Your chart is wrong for this hand: it says line 49, 2 to a Royal (K–10).");
    expect(say("4c Kc 9s Tc 5s", 0b01010, "Expert")).toBe("You followed your chart (line 49, 2 to a Royal (K–10)), but it's wrong for this hand.");
    expect(say("Td Jd 2d Ah 4s", 0b01010, "Beginner", "the ladder's Beginner chart")).toBe("You followed the ladder's Beginner chart (line 12, Unsuited AJ), but it's wrong for this hand. Expert line 43 is right: 2 to a Royal (J–10).");
    expect(say("4c Kc 9s Tc 5s", 0b01011, "Expert", "the ladder's Expert chart")).toBe("The ladder's Expert chart is wrong for this hand: it says line 49, 2 to a Royal (K–10).");
    // No chart of that name, or none at all: nothing, never a guess.
    expect(chartRuleText({ hand: parseHand("7c 7d Ks 4h 2c"), familyId: "jacks_or_better", results: [], best: { mask: 3, label: "LP", ev: 1 }, held: 7, charts: [], tier: "Beginner" })).toBeNull();
  }, 120_000);

  it("puts a card kept with either of two equal pairs down to that card (Deuces Wild)", async () => {
    const { analysis, charts } = await load("deuces-wild-full-pay");
    const say = (cards: string, held: number) => rule(analyzeHandFast(parseHand(cards), analysis.valueVector, analysis.familyId), held, charts, "Beginner");
    expect(say("3c 3d 4h 5c 5s", 0b00111)).toBe("Your chart: line 15, Pair of 3s through Tens. Hold the pair alone.");
    expect(say("3c 3d 4h 5c 5s", 0b11100)).toBe("Your chart: line 15, Pair of 3s through Tens. Hold the pair alone. 5♣ 5♠ is worth the same as the best hold shown.");
  }, 120_000);

  it("tells two holds of one short name apart by the details that differ", () => {
    expect(namesApart("4ST_inside_h4", "4ST_inside_h3", "jacks_or_better")).toEqual(["4 to an Inside Straight (4 high cards)", "4 to an Inside Straight (3 high cards)"]);
    expect(namesApart("D0_4ST_g0_w2_d0", "D0_4ST_g1_w1_d0", "deuces_wild")).toEqual(["4 to a Straight (0 gaps; 2 straight patterns)", "4 to a Straight (1 gap; 1 straight pattern)"]);
    expect(namesApart("2RF_QJ|pen:none", "2RF_QJ", "jacks_or_better")).toEqual(["2 to a Royal (Q–J) (no penalty cards)", "2 to a Royal (Q–J)"]);
    expect(namesApart("4FL", "LP", "jacks_or_better")).toEqual(["4 to a Flush", "Low pair"]);
  });
});
