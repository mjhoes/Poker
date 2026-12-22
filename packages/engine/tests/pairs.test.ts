import { afterAll, describe, expect, it } from "vitest";
import {
  analyzeGame, analyzeHandFast, clearSubsetCache, clearTrainingCache, generateHand, getCanonicalHands, gradeDecision, pairHands,
  registerTrainingAnalysis, standardVariant,
} from "../src/index";
import { getLibraryPayTable } from "../../paytables/src/index";

/*
 * A confusion pair's hands (docs/21-REVIEW-AND-WEAKNESS.md): the right hold is best, and the hold chosen instead is there
 * and costs EV. Checked against grading itself: a hold graded a mistake on a deal always makes it one of that pair's hands,
 * and no other deal is.
 */
afterAll(() => { clearTrainingCache(); clearSubsetCache(); });
const base = (label: string) => label.split("|")[0];
for (const [slug, coins] of [["jacks-or-better-9-6", 5], ["double-double-bonus-9-6", 1], ["deuces-wild-nsud", 5], ["deuces-wild-full-pay", 3]] as const) {
  describe(`${slug} at ${coins} coins`, () => {
    clearSubsetCache();
    const table = getLibraryPayTable(slug), vector = standardVariant.valueVector(table, coins, {});
    const game = analyzeGame(table.familyId, vector, undefined, { betCoins: coins });
    const pairs = pairHands(game), hands = getCanonicalHands();
    /** Every hold that would be graded a mistake on a deal, by its label. */
    const mistakes = (hand: (typeof hands)[number]["hand"]) => {
      const analysis = analyzeHandFast(hand, vector, table.familyId);
      return new Set(analysis.results.filter(row => !gradeDecision(analysis, row.mask).correct).map(row => row.label));
    };
    const tied = hands.filter(({ id }) => { const row = game.perHand.get(id)!; return row.ev - row.secondEv <= 1e-9; });
    const sample = [...hands.filter((_, index) => index % 97 === 0), ...tied];

    it("are the deals where that hold would be graded a mistake, ties included", () => {
      expect(tied.length).toBeGreaterThan(20);
      const labels = new Set<string>();
      const perHand = sample.map(({ id, hand }) => { const wrong = mistakes(hand); for (const label of wrong) labels.add(label); return { id, wrong }; });
      for (const { id, wrong } of perHand) {
        const { bestLabel } = game.perHand.get(id)!;
        const bases = new Set([...wrong].map(base));
        const differing = [...labels].filter(label => pairs.includes(id, { correct: bestLabel, confusedWith: label }) !== (wrong.has(label) || bases.has(label)));
        expect(differing).toEqual([]);
        expect(pairs.includes(id, { correct: `not ${bestLabel}`, confusedWith: [...wrong][0] })).toBe(false);
      }
    }, 120_000);
    it("list the same deals, and drills deal only those, by their real frequency", () => {
      const row = [...game.perHand.values()].find(item => item.bestLabel.includes("|"))!;
      const wrong = [...mistakes(hands.find(({ id }) => game.perHand.get(id) === row)!.hand)].map(base).find(label => /4ST|3FL|1H/.test(label)) ?? "DRAW5";
      const pair = { correct: base(row.bestLabel), confusedWith: wrong };
      const ids = pairs.ids(pair);
      expect(ids.length).toBeGreaterThan(0);
      expect(new Set(ids)).toEqual(new Set(hands.filter(({ id }) => pairs.includes(id, pair)).map(({ id }) => id)));
      expect(pairs.exists(pair)).toBe(true);
      const key = `${slug}:${coins}`;
      registerTrainingAnalysis(key, game);
      const total = ids.reduce((sum, id) => sum + game.perHand.get(id)!.weight, 0), first = game.perHand.get(ids[0])!.weight;
      const draw = (point: number) => { let used = false; return generateHand({ analysisKey: key, targetPairs: [pair], random: () => used ? 0.5 : (used = true, point / total) }).canonicalHandId; };
      expect([draw(0), draw(first - 0.5)]).toEqual([ids[0], ids[0]]);
      if (ids.length > 1) expect(draw(first + 0.5)).toBe(ids[1]);
    }, 60_000);
    it("don't exist for a category the table never offers", () => {
      const { bestLabel } = game.perHand.get(hands[0].id)!;
      expect(pairs.exists({ correct: bestLabel, confusedWith: "NOT_A_HOLD" })).toBe(false);
      expect(pairs.ids({ correct: "NOT_A_HOLD", confusedWith: bestLabel })).toEqual([]);
    }, 60_000);
    it("say how much of a best hold and runner-up they cover", () => {
      const pair = { correct: game.perHand.get(sample[0].id)!.bestLabel, confusedWith: "DRAW5" };
      const seen = new Map<string, Set<boolean>>();
      for (const [id, row] of game.perHand) if (base(row.bestLabel) === pair.correct || row.bestLabel === pair.correct) {
        const key = `${row.bestLabel}\t${row.secondLabel}`; seen.set(key, (seen.get(key) ?? new Set()).add(pairs.includes(id, pair)));
      }
      for (const [key, inside] of seen) {
        const [best, second] = key.split("\t");
        expect(pairs.share(pair, best, second)).toBe(inside.size === 2 ? "some" : inside.has(true) ? "all" : "none");
      }
      expect(pairs.share(pair, "NOT_A_HOLD", "DRAW5")).toBe("none");
    }, 60_000);
  });
}
