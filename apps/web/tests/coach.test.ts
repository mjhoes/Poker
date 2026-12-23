import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeContext, computeStatistics } from "@perfect-draw/engine";
import type { StatsReportView } from "@perfect-draw/shared";
import type { LLMProvider, TextRequest } from "../src/ai/types";
import { setProviderFactory } from "../src/ai/router";
import { aiService } from "../src/ai/store";
import { coachFacts, coachProblem, coachScope, coachService } from "../src/ai/coach";
import { db, initializeDatabase } from "../src/data/db";
import { backupService } from "../src/services/backup";

/*
 * The AI coach report: facts from the Statistics report only, a reply whose numbers all come from the facts (one retry,
 * then nothing saved), saved with its scope, listed newest first, deleted, and carried by backups (an older backup
 * without reports still restores).
 */
const JACKS = "83f530fb5d825acdb45a83eef831d2dae221a2c455202b6b063d44732d829493";
const report = {
  familyId: "jacks_or_better", coins: 5, n: 240, errors: 31, accuracyPct: 87.0833, evLostPer1000: 61.234, optimalReturnPct: 99.5439,
  asDrilledReturnPct: 98.31, evLostTotal: 14.7,
  categories: [
    { label: "4FL", n: 40, errors: 9, errorRate: 0.2234, avgEvLoss: 0.4123, evLostTotal: 3.7 },
    { label: "LP", n: 60, errors: 4, errorRate: 0.07, avgEvLoss: 0.31, evLostTotal: 1.2 },
    { label: "RF", n: 0, errors: 0, errorRate: 0.5, avgEvLoss: 0, evLostTotal: 0 },
  ],
  confusion: [{ bestLabel: "4FL", chosenLabel: "LP", errors: 7, evLostTotal: 2.9 }, { bestLabel: "LP", chosenLabel: "LP", errors: 0, evLostTotal: 0 }],
  trend: [{ at: Date.UTC(2026, 10, 26), n: 120, errors: 20, accuracyPct: 83.33 }, { at: Date.UTC(2026, 10, 27), n: 120, errors: 11, accuracyPct: 90.83 }],
  context: analyzeContext([]),
} as unknown as StatsReportView;
const scope = coachScope({ paytableId: JACKS, coins: 5, mode: "drill" }, "9/6 Jacks or Better · 5 coins · Rapid Drill");

beforeEach(async () => {
  await db.transaction("rw", db.tables, async () => { for (const table of db.tables) await table.clear(); });
  await initializeDatabase();
});
afterEach(() => setProviderFactory(null));
function fake(replies: object[]) {
  const sent: string[] = [];
  setProviderFactory(async (provider): Promise<LLMProvider> => ({
    id: provider,
    async text<T>(request: TextRequest<T>) {
      sent.push(request.prompt);
      return { data: request.schema.parse(replies.shift()) as T, model: "claude-test", inputTokens: 2000, outputTokens: 500 };
    },
    async test() { return { ok: true as const }; },
  }));
  return sent;
}

describe("the coach report", () => {
  it("is given the report's own figures: weaknesses with hands seen, confusions with mistakes, the trend and context", () => {
    const facts = coachFacts(report, { payTable: "9/6 Jacks or Better", summary: scope.summary });
    expect(facts).toMatchObject({ game: "Jacks or Better", firstAnswers: 240, mistakes: 31, accuracy: "87.1%", costOfMistakes: "1.225%", optimalReturn: "99.544%" });
    expect(facts.biggestWeaknesses).toEqual([
      { hand: "4 to a Flush", decisions: 40, mistakes: 9, mistakeShareOfDecisions: "22.5%", avgCostPerMistake: "8.2%" },
      { hand: "Low pair (Tens or lower)", decisions: 60, mistakes: 4, mistakeShareOfDecisions: "6.7%", avgCostPerMistake: "6.2%" },
    ]);
    expect(facts.costliestConfusions).toEqual([{ bestHold: "4 to a Flush", youHeld: "Low pair (Tens or lower)", times: 7, costOfAllBets: "0.242%" }]);
    expect(facts.recentDays).toEqual([{ day: "2026-11-26", decisions: 120, accuracy: "83.3%" }, { day: "2026-11-27", decisions: 120, accuracy: "90.8%" }]);
    expect(facts.whenMistakesHappen).toBe("Not enough recent hands to check (0 of 30).");
  });

  it("names a kept kicker, in words so that it allows no new number", () => {
    const kicker = { ...report, confusion: [{ bestLabel: "HP", chosenLabel: "HP", errors: 3, evLostTotal: 2.9, extras: [[0, 1]] }, { bestLabel: "3K", chosenLabel: "3K", errors: 6, evLostTotal: 1.9, extras: [[0, 2]] }] } as unknown as StatsReportView;
    const facts = coachFacts(kicker, { payTable: "Jacks", summary: "" });
    expect(facts.costliestConfusions.map(row => [row.bestHold, row.youHeld])).toEqual([
      ["High pair (Jacks or better)", "High pair (Jacks or better) + kicker"], ["Three of a kind", "Three of a kind + two cards"]]);
    const reply = { headline: "Drop the kicker.", wins: [], focus: ["You held a high pair + kicker."], plan: ["Train."] };
    expect(coachProblem(reply, facts)).toBeNull();
    expect(coachProblem({ ...reply, headline: "You kept 2 cards too many." }, facts)).toContain("Numbers not in the DATA: 2.");
  });

  it("gives observed mistake shares, never the ranking's estimate as a record: one right answer is 0% wrong, not 33.3%", () => {
    const stats = computeStatistics([{ bestLabel: "LP", chosenLabel: "LP", evLoss: 0, createdAt: Date.now() - 1000 }],
      { familyId: "jacks_or_better", coins: 5, optimalReturnPct: 99.5439, frequencies: { LP: 0.5, "4FL": 0.5 } }, Date.now());
    const lowPair = stats.categories.find(category => category.label === "LP")!;
    expect([lowPair.n, lowPair.errors, Number((lowPair.errorRate * 100).toFixed(1))]).toEqual([1, 0, 33.3]); // the estimate
    const facts = coachFacts({ ...stats, denominations: [25], undenominatedArchived: 0, context: analyzeContext([]) }, { payTable: "9/6 Jacks or Better", summary: scope.summary });
    expect(facts.biggestWeaknesses).toEqual([{ hand: "Low pair (Tens or lower)", decisions: 1, mistakes: 0, mistakeShareOfDecisions: "0%", avgCostPerMistake: "0%" }]);
    expect(facts.units).toContain("observed shares of first answers (mistakes ÷ decisions)");
    const reply = { headline: "Low pairs: 33.3% wrong.", wins: [], focus: ["Low pairs."], plan: ["Train."] };
    expect(coachProblem(reply, facts)).toBe("Numbers not in the DATA: 33.3. Use only numbers that appear in the DATA, in its units.");
  });

  it("only takes replies whose numbers are all in the facts, and of the right shape", () => {
    const facts = coachFacts(report, { payTable: "9/6 Jacks or Better", summary: scope.summary });
    const good = { headline: "Accuracy reached 90.8% on your latest day.", wins: ["Low pairs: 4 mistakes in 60."], focus: ["4 to a Flush: 22.5% wrong."], plan: ["Run the Weakness Trainer."] };
    expect(coachProblem(good, facts)).toBeNull();
    expect(coachProblem({ ...good, headline: "You improved by 7.5 points." }, facts)).toBe("Numbers not in the DATA: 7.5. Use only numbers that appear in the DATA, in its units.");
    expect(coachProblem({ ...good, headline: "Mistakes cost 1.225% of your bets." }, facts)).toBeNull();
    // The same figure in any other unit (credits, which reports used to have, coins, money, bets) is refused.
    for (const wrong of ["1.225 credits", "1.225 coins", "$1.225", "1.225 dollars", "1.225 cents", "1.225 × your bet", "1.225 times your bet", "1.225x"])
      expect(coachProblem({ ...good, headline: `Mistakes cost ${wrong}.` }, facts), wrong).toMatch(/^Figures not in the DATA's units: /);
    // Money is fine only as a sum the facts state: the denomination the report is filtered to.
    const quarters = coachFacts(report, { payTable: "9/6 Jacks or Better", summary: `${scope.summary} · 25¢ only` });
    for (const same of ["25¢", "25 cents", "twenty-five cents"]) expect(coachProblem({ ...good, headline: `Your ${same} hands went well.` }, quarters), same).toBeNull();
    for (const other of ["$25", "25 dollars", "€25", "$1.225", "31¢"]) expect(coachProblem({ ...good, headline: `Mistakes cost ${other}.` }, quarters), other).toMatch(/^Figures not in the DATA's units: /);
    expect(coachProblem({ ...good, headline: "Your 25¢ hands went well." }, coachFacts(report, { payTable: "9/6 Jacks or Better", summary: "" }))).not.toBeNull();
    // The bet and the denomination are figures of the facts too, but never what a mistake costs.
    for (const wrong of ["Mistakes cost 5 coins.", "Mistakes cost you about five coins per hand.", "Mistakes cost 25 cents.", "Mistakes cost 25¢ per coin.", "You lose 25¢ a hand to mistakes.", "A loss of 5 coins.",
      "Your mistakes: 5 coins each.", "You play 5 coins behind.", "You leave 5 coins on the table.", "Each miss is a 25¢ leak.", "At 5 coins, mistakes cost 5 coins.", "Mistakes cost 5 credits."])
      expect(coachProblem({ ...good, headline: wrong }, quarters), wrong).toMatch(/^Figures not in the DATA's units: /);
    for (const right of ["You bet 5 coins.", "At 5 coins per line you lose 1.225% of your bets.", "Mistakes cost 1.225% of your bets at 5 coins.", "Your 5-coin hands went well.", "Keep playing 25¢.", "With a bet of five coins, mistakes cost 1.225%.",
      "On 25¢ games, mistakes cost 1.225% of your bets.", "Mistakes at 25 cents cost 1.225%."])
      expect(coachProblem({ ...good, headline: right }, quarters), right).toBeNull();
    // Nor is an accuracy, a return or a share of decisions; as themselves they are fine, also in a sentence about costs.
    for (const wrong of ["Mistakes cost 87.1% of your bets.", "Mistakes cost you 99.544%.", "You give up 22.5% of your bet on flush draws.", "Your mistakes throw away 87.1% of your bets.",
      "Mistakes cost 8.2% of your bets.", "Your mistakes cost 8.2% of your bets, mostly on 4 to a Flush.", "Each mistake costs 1.225% of your bet.", "High pair mistakes cost 6.2% of your bet each.", "4 to a Flush cost 1.225% of your bet each time.", "4 to a Flush cost 8.2% of your bet overall."]) // what one mistake costs isn't what they all do
      expect(coachProblem({ ...good, headline: wrong }, facts), wrong).toMatch(/^Figures not in the DATA's units: /);
    for (const right of ["You lost the best hold on 22.5% of flush draws.", "Mistakes cost 1.225% of your bets with 87.1% accuracy.", "Flush draws cost you 8.2% of the bet per mistake.", "Low pair mistakes cost 6.2% of your bet each.", "The best possible return is 99.544% of your bets.", "4 to a Flush is your biggest leak. You missed 9 of 40. That costs 8.2% of your bet each time.",
      "Mixing up 4 to a Flush and a low pair cost 0.242% of all your bets.", "You lose ground: 83.3% on the first day."])
      expect(coachProblem({ ...good, headline: right }, facts), right).toBeNull();
    // A count given as a percentage is refused; the count itself is fine.
    expect(coachProblem({ ...good, headline: "Mistakes cost 31% of your bets." }, facts)).toContain("units: 31%.");
    expect(coachProblem({ ...good, headline: "31 mistakes in 240 first answers at 5 coins: 87.1% right." }, facts)).toBeNull();
    expect(coachProblem({ ...good, focus: [] }, facts)).toBe("Give 1 to 3 focus items.");
    expect(coachProblem({ ...good, plan: ["a", "b", "c", "d", "e"] }, facts)).toBe("Give 1 to 4 plan steps.");
  });

  it("is written with one retry, saved with its scope, listed newest first and deleted; backups carry it", async () => {
    await aiService.setKey("anthropic", "sk-ant-test-key");
    const facts = coachFacts(report, { payTable: "9/6 Jacks or Better", summary: scope.summary });
    const sent = fake([
      { headline: "Up 7.5 points this week.", wins: [], focus: ["Flush draws."], plan: ["Train."] },
      { headline: "Accuracy reached 90.8% on your latest day.", wins: ["Low pairs are solid."], focus: ["4 to a Flush: 22.5% wrong."], plan: ["Run the Weakness Trainer.", "Make heuristic cards."] },
    ]);
    const { record } = await coachService.write({ scope, facts, provider: "anthropic", tier: "light" });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("Numbers not in the DATA: 7.5");
    expect(record).toMatchObject({ scope, report: { headline: "Accuracy reached 90.8% on your latest day.", wins: ["Low pairs are solid."] }, model: "claude-test" });
    expect(record.facts).toEqual(JSON.parse(JSON.stringify(facts)));
    fake([{ headline: "Second report.", wins: [], focus: ["Flush draws."], plan: ["Train."] }]);
    const { record: second } = await coachService.write({ scope, facts, provider: "anthropic", tier: "light" });
    expect((await coachService.list(JACKS, 5)).map(row => row.id)).toEqual([second.id, record.id]);
    expect(await coachService.list(JACKS, 1)).toEqual([]);

    // A report that fails twice is never saved.
    fake([{ headline: "Up 7.5 points.", wins: [], focus: ["x"], plan: ["y"] }, { headline: "Up 7.5 points.", wins: [], focus: ["x"], plan: ["y"] }]);
    await expect(coachService.write({ scope, facts, provider: "anthropic", tier: "light" })).rejects.toThrow("Numbers not in the DATA: 7.5");
    expect(await coachService.list(JACKS, 5)).toHaveLength(2);

    // Backups carry the reports; a backup from before they existed restores with none.
    const text = await backupService.export();
    await backupService.import(text);
    expect((await coachService.list(JACKS, 5)).map(row => row.id)).toEqual([second.id, record.id]);
    const older = JSON.parse(text) as { tables: Record<string, unknown> };
    delete older.tables.coachReports;
    await backupService.import(JSON.stringify(older));
    expect(await coachService.list(JACKS, 5)).toEqual([]);

    // Deleting a report removes it.
    fake([{ headline: "Third report.", wins: [], focus: ["Flush draws."], plan: ["Train."] }]);
    const { record: third } = await coachService.write({ scope, facts, provider: "anthropic", tier: "light" });
    expect((await coachService.list(JACKS, 5)).map(row => row.id)).toEqual([third.id]);
    await coachService.remove(third.id);
    expect(await coachService.list(JACKS, 5)).toEqual([]);
  });
});
