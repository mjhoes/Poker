import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeHandFast, parseHand, standardVariant } from "@perfect-draw/engine";
import { getLibraryPayTable } from "@perfect-draw/paytables";
import { db, initializeDatabase } from "../src/data/db";
import { checkNumbers, checkUnits, comparisonKey, explainFacts, factNumbers, figureProblem } from "../src/ai/explain-facts";
import { explainService } from "../src/ai/explain";
import { setProviderFactory } from "../src/ai/router";
import { aiService, usageService, useAiStore } from "../src/ai/store";
import type { LLMProvider, TextRequest } from "../src/ai/types";
import { compareHolds, comparisonSummary } from "../src/table/hold-breakdown";

const table = getLibraryPayTable("jacks-or-better-9-6");
const hand = parseHand("Ah Kh Qh 7h 7c");
const analysis = analyzeHandFast(hand, standardVariant.valueVector(table, 5, {}), table.familyId);
const royalDraw = 0b00111, sevens = 0b11000;
const comparison = compareHolds(analysis, royalDraw, sevens);
const baseInput = {
  hand, gameName: "Jacks or Better", payTableName: table.name, coins: 5,
  best: { mask: royalDraw, name: "3 to a Royal Flush" }, other: { mask: sevens, name: "Low pair", role: "Your hold" as const },
  comparison, summary: comparisonSummary(comparison, { a: "The best hold", b: "Your hold" }, 5),
};
const facts = explainFacts(baseInput);

describe("the facts the model is given", () => {
  it("are the engine's comparison, formatted as the app shows it", () => {
    expect(facts.units).toContain("percentages of the bet (5 coins per line)");
    expect(facts.hand).toEqual(["A♥", "K♥", "Q♥", "7♥", "7♣"]);
    expect(facts.bestHold).toMatchObject({ keep: "A♥ K♥ Q♥", name: "3 to a Royal Flush", possibleDraws: 1081, worth: "138.7% of your bet" });
    expect(facts.comparedHold).toMatchObject({ who: "Your hold", keep: "7♥ 7♣" });
    expect(facts.bestHoldIsWorthMoreBy).toBe("56.3% of your bet");
    const royal = facts.finalHands.find(row => row.hand === "Royal Flush")!;
    expect(royal).toMatchObject({ paysCreditsAtThisBet: 4000, bestHold: { chance: "1 in 1,081", value: "74.0%" }, comparedHold: { chance: "—", value: "0%" }, difference: "+74.0%", deciding: true });
  });
  it("include the strategy chart's line when it is known, and its numbers become allowed", () => {
    const withChart = explainFacts({ ...baseInput, chart: { chart: "Expert", line: 9, of: 47, rule: "3 to a Royal Flush", agreesWithBestHold: true } });
    expect(withChart.strategyChart).toEqual({ chart: "Expert", line: 9, of: 47, rule: "3 to a Royal Flush", agreesWithBestHold: true });
    expect(checkNumbers("On the Expert chart, line 9 of 47 picks it.", factNumbers(withChart))).toEqual([]);
    expect("strategyChart" in facts).toBe(false);
  });
  it("list every number they contain, including card ranks and counts inside names", () => {
    const numbers = factNumbers(facts);
    for (const n of [4000, 1081, 74, 7, 3, 5]) expect(numbers).toContain(n);
  });
  it("key a comparison by hand, table, bet and both holds", () => {
    expect(comparisonKey({ hand, paytableId: table.id, coins: 5, bestMask: royalDraw, otherMask: sevens })).toBe(`${hand.join(".")}|${table.id}|5|7|24`);
  });
});

describe("the number check", () => {
  const allowed = factNumbers(facts);
  it("accepts the data's numbers however they are formatted", () => {
    expect(checkNumbers("The royal comes 1 in 1,081 draws (or 1 in 1081) and is worth 74.0%, or 74% of your bet.", allowed)).toEqual([]);
    expect(checkNumbers("Keep A♥ K♥ Q♥ rather than the pair of 7s; a royal pays 4,000 at 5 coins.", allowed)).toEqual([]);
  });
  it("checks numbers written as words, and rejects ratios the model would have to calculate", () => {
    expect(checkNumbers("The best hold wins ninety-nine percent of the time.", allowed)).toEqual(["ninety-nine"]);
    expect(checkNumbers("It wins two percent more often.", allowed)).toEqual(["two"]);
    expect(checkNumbers("A royal comes about once in a thousand draws.", allowed)).toEqual(["thousand"]);
    expect(checkNumbers("Keep three cards and draw two; Three of a Kind and Two Pair still pay.", allowed)).toEqual([]);
    expect(checkNumbers("The pair is twice as likely to win, and three times as likely to improve.", allowed)).toEqual(["twice", "three times as"]);
    expect(checkNumbers("Half the value comes from the royal.", allowed)).toEqual(["Half"]);
    expect(checkNumbers("Seven draws in fourteen improve.", allowed.filter(n => n !== 14))).toEqual(["fourteen"]);
  });
  it("rejects a number the data doesn't have, or a whole number rounded from a decimal", () => {
    expect(checkNumbers("The royal comes once in 1,000 draws.", allowed)).toEqual(["1,000"]);
    expect(checkNumbers("That is worth 56% of your bet.", allowed)).toEqual(["56"]);
    expect(checkNumbers("It wins 63% of the time and 63% again.", allowed)).toEqual(["63"]);
  });
});

describe("the unit check", () => {
  it("takes the facts' percentages as percentages and pays as credits, never one for the other", () => {
    expect(checkUnits("Worth 138.7% of your bet; a royal pays 4,000 credits at 5 coins, 74% of the value, 1 in 1,081 draws.", facts)).toEqual([]);
    expect(checkUnits("The royal adds 74.0 credits.", facts)).toEqual(["74.0 credits"]);
    expect(checkUnits("It wins 1,081% of the time.", facts)).toEqual(["1,081%"]);
    // A percentage is not a multiple of the bet, and never money.
    for (const wrong of ["138.7 × your bet", "138.7× your bet", "138.7x", "138.7 times your bet", "138.7 times the bet", "138.7 times", "$138.70", "138.7 dollars", "138.7 cents", "74 dollars", "USD 138.7", "138.7 of your credits"])
      expect(checkUnits(`Worth ${wrong}.`, facts).length, wrong).toBe(1);
    expect(checkUnits("Worth seventy-four dollars.", facts)).toEqual(["74 dollars"]);
  });
  it("takes a pay or the bet only as that, never as what a hold is worth or a mistake costs", () => {
    // Jacks or Better pays 5 credits and the bet is 5 coins: both figures are in the facts.
    for (const wrong of ["The best hold is worth 5 credits.", "The best hold is worth 5 credits more.", "Holding the pair costs 5 credits.", "Holding the pair costs you five coins.", "You give up 5 coins with the pair.",
      "The advantage is 5 credits.", "It wins 5 credits more.", "The pair is 5 coins worse.", "It returns 5 credits on average.", "The best hold has a value of 30 credits."])
      expect(checkUnits(wrong, facts), wrong).toHaveLength(1);
    for (const right of ["Jacks or Better pays 5 credits.", "A high pair pays back your 5 coins.", "A royal is worth 4,000 credits.", "The 4,000-credit royal decides it.", "The royal (4,000 credits) decides it.", "You give up a 4,000-credit royal for a pair.", "You bet 5 coins.",
      "It costs 56.3% of your bet to chase a flush that pays 30 credits.", "At 5 coins a flush pays 30 credits.", "The big 4,000-credit payoff comes 1 in 1,081 draws."])
      expect(checkUnits(right, facts), right).toEqual([]);
    const winsOn = facts.bestHold.winsOn.replace(" of draws", "");
    expect(checkUnits(`The pair costs ${winsOn} of your bet.`, facts)).toEqual([winsOn]);
    expect(checkUnits(`The best hold wins on ${winsOn} of draws, and the pair costs 56.3% of your bet.`, facts)).toEqual([]);
  });
  it("knows a final hand by the names a player uses", () => {
    const f = { finalHands: [{ hand: "Jacks or Better", paysCreditsAtThisBet: 5, difference: "+32.2%" }, { hand: "Straight", paysCreditsAtThisBet: 20, difference: "+2.0%" }] };
    for (const t of ["High pairs add another 32.2% of your bet.", "A high pair adds 32.2% of your bet to the best hold.", "You give up a sure 20 credits for a shot at the royal."]) expect(checkUnits(t, f), t).toEqual([]);
    expect(checkUnits("The straight adds 32.2% of your bet.", f)).toHaveLength(1);
  });
  it("knows a worth of many bets isn't credits either", () => {
    const large = analyzeHandFast(parseHand("Kh Qh Jh Th 9c"), standardVariant.valueVector(table, 5, {}), table.familyId);
    const versus = compareHolds(large, 0b01111, 0b11111);
    const data = explainFacts({ ...baseInput, hand: large.hand, comparison: versus, best: { mask: 0b01111, name: "4 to a Royal Flush" }, other: { mask: 0b11111, name: "Straight", role: "Your hold" }, summary: comparisonSummary(versus, { a: "The best hold", b: "Your hold" }, 5) });
    const worth = data.bestHold.worth.match(/^(\d+\.\d\d)\s× your bet$/)![1];
    expect(checkNumbers(`Worth ${worth} × your bet.`, factNumbers(data))).toEqual([]);
    expect(checkUnits(`Worth ${worth} × your bet.`, data)).toEqual([]);
    // "Times the bet" is the facts' own way to say ×, not a ratio worked out; a figure without × is still refused.
    expect(figureProblem(`Worth ${worth} times the bet.`, data)).toBeNull();
    expect(figureProblem("It pays 250 times the bet.", data)).toContain("250 times the");
    expect(figureProblem(`It is ${worth} times the value.`, data)).toContain("times the");
    expect(checkUnits(`Worth ${worth} credits, or ${worth}%.`, data)).toEqual([`${worth}%`, `${worth} credits`]);
  });
  it("never takes what a hold is worth as what a mistake costs, as a percentage or in bets", () => {
    // Two holds worth many bets, 5.7% of the bet apart: "15×" is in the facts, but only as a worth.
    const close = { ...facts, bestHold: { ...facts.bestHold, worth: "15.05 × your bet" }, comparedHold: { ...facts.comparedHold, worth: "15.00 × your bet" }, bestHoldIsWorthMoreBy: "5.7% of your bet", finalHands: [], engineSummary: "" };
    for (const wrong of ["Mistakes cost 15.05× your bet.", "Holding the pair costs you 15.05 times your bet.", "The mistake is 15.05× your bet.", "You give up 15.05 × your bet.", "The best hold is worth 15.05× your bet more.", "A gap of 15.05×."])
      expect(checkUnits(wrong, close), wrong).toHaveLength(1);
    for (const right of ["The best hold is worth 15.05× your bet.", "Holding the pair costs 5.7% of your bet, though it is worth 15.00× your bet too.", "You give up a hold worth 15.05 × your bet.", "At 15.05× your bet, the best hold is only 5.7% of your bet better."])
      expect(checkUnits(right, close), right).toEqual([]);
    for (const wrong of ["Holding the pair costs 138.7% of your bet.", "The best hold is worth 138.7% of your bet more.", "The difference is 138.7%.", "It is worth more by 138.7% of your bet.", "Holding the pair throws away 138.7% of your bet.", "The pair costs you a lot: 138.7% of your bet.", "The mistake costs you, on average, 138.7% of your bet.",
      "138.7% of your bet is lost when you keep the pair.", "Holding the pair sets you back 138.7% of your bet."])
      expect(checkUnits(wrong, facts), wrong).toEqual(["138.7%"]);
    expect(checkUnits("The three royal cards are worth 56.3% of your bet.", facts)).toEqual(["56.3%"]); // the gap, not the worth
    // What one final hand adds is not the whole gap: it counts only where that hand is named.
    expect(checkUnits("Holding the pair costs 74.0% of your bet.", facts)).toEqual(["74.0%"]);
    for (const right of ["Holding the pair costs 56.3% of your bet.", "Without the royal you lose 74.0% of your bet.", "The royal is worth 74.0% of your bet to the best hold.", "The best hold is worth 138.7% of your bet, 56.3% of your bet more.", "The royal decides it. You give up 74.0% of your bet there.", "Three of a Kind is worth 15 credits."])
      expect(checkUnits(right, facts), right).toEqual([]);
  });
});

describe("explaining a comparison", () => {
  const good = { summary: "Keep A♥ K♥ Q♥: the royal draw is worth far more.", why: "A royal comes 1 in 1,081 draws and adds 74.0% of your bet.", howToRemember: "Three to a royal beats a low pair.", commonMistake: "Holding the pair of 7s because it already pays nothing." };
  let replies: unknown[] = [];
  let prompts: string[] = [];
  beforeEach(async () => {
    await db.transaction("rw", db.tables, async () => { for (const t of db.tables) await t.clear(); });
    await initializeDatabase();
    useAiStore.setState({ keys: {}, settings: null });
    await aiService.load();
    await aiService.setKey("anthropic", "sk-ant");
    replies = []; prompts = [];
    setProviderFactory(async (provider): Promise<LLMProvider> => ({
      id: provider,
      async text<T>(request: TextRequest<T>) {
        prompts.push(request.prompt);
        return { data: replies.shift() as T, model: request.model, inputTokens: 2500, outputTokens: 900 };
      },
      async test() { return { ok: true as const }; },
    }));
  });
  afterEach(() => setProviderFactory(null));
  const key = comparisonKey({ hand, paytableId: table.id, coins: 5, bestMask: royalDraw, otherMask: sevens });

  it("estimates the cost before asking, by tier", () => {
    const light = explainService.estimate(facts, "anthropic", "light"), heavy = explainService.estimate(facts, "anthropic", "heavy");
    expect(light).toBeGreaterThan(0);
    expect(heavy).toBeGreaterThan(light * 30);
    expect(heavy).toBeLessThan(0.1);
  });
  it("saves a checked explanation with its real cost and finds it again for free", async () => {
    replies.push(good);
    const { record, calls } = await explainService.explain({ key, facts, provider: "anthropic", tier: "heavy" });
    expect(calls).toBe(1);
    expect(record).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", tier: "heavy", inputTokens: 2500, outputTokens: 900, explanation: good });
    expect(record.estCost).toBeCloseTo((2500 * 4 + 900 * 20) / 1e6, 12);
    expect(prompts[0]).toContain("\"chance\": \"1 in 1,081\"");
    expect(await explainService.saved(key, "anthropic", "heavy", "Beginner")).toEqual(record);
    expect(await explainService.saved(key, "anthropic", "light", "Beginner")).toBeNull();
  });
  it("saves an explanation under the model that actually wrote it, after a fallback", async () => {
    const { AiError } = await import("../src/ai/types");
    await aiService.setKey("openai", "sk-oai");
    await aiService.updateSettings({ fallbackEnabled: true });
    setProviderFactory(async (provider): Promise<LLMProvider> => ({
      id: provider,
      async text<T>(request: TextRequest<T>) {
        if (provider === "anthropic") throw new AiError("rate_limit", "busy");
        return { data: good as T, model: request.model, inputTokens: 2500, outputTokens: 900 };
      },
      async test() { return { ok: true as const }; },
    }));
    const { record } = await explainService.explain({ key, facts, provider: "anthropic", tier: "heavy" });
    expect(record).toMatchObject({ provider: "openai", model: "gpt-6.2-astra", tier: "heavy" });
    expect(await explainService.saved(key, "anthropic", "heavy", "Beginner")).toBeNull();
    expect(await explainService.saved(key, "openai", "heavy", "Beginner")).toEqual(record);
    expect(await explainService.latest(key, "Beginner")).toEqual(record);
  });
  it("a saved explanation is shown only with the chart whose line it was given", async () => {
    const chartFacts = (chart: "Beginner" | "Expert") => explainFacts({ ...baseInput, chart: { chart, line: 3, of: 15, rule: "3 to a Royal Flush", agreesWithBestHold: true } });
    const ask = async (chart: "Beginner" | "Expert") => {
      replies.push({ ...good, howToRemember: `Line 3 of the ${chart} chart.` });
      return (await explainService.explain({ key, facts: chartFacts(chart), provider: "anthropic", tier: "heavy" })).record;
    };
    const expert = await ask("Expert");
    expect(expert.chart).toBe("Expert");
    expect(prompts.at(-1)).toContain("\"chart\": \"Expert\"");
    expect(await explainService.saved(key, "anthropic", "heavy", "Beginner")).toBeNull();
    expect(await explainService.latest(key, "Beginner")).toBeNull();
    // Both charts' explanations are kept, each with its own.
    const beginner = await ask("Beginner");
    for (const [chart, record] of [["Expert", expert], ["Beginner", beginner]] as const) {
      expect(await explainService.saved(key, "anthropic", "heavy", chart)).toEqual(record);
      expect(await explainService.latest(key, chart)).toEqual(record);
    }
  });
  it("never finds, replaces or deletes an explanation saved in the old units (credits), with or without a chart recorded", async () => {
    replies.push(good);
    const { record } = await explainService.explain({ key, facts, provider: "anthropic", tier: "heavy" });
    expect(record).toMatchObject({ promptVersion: 2, chart: null, id: expect.stringMatching(/^v2\|.*\|none$/) });
    await db.records("aiExplanations").delete(record.id);
    const { chart: _chart, ...rest } = { ...record, promptVersion: 1, createdAt: record.createdAt + 1000, explanation: { ...good, why: "The royal adds 3.70 credits." } };
    const id = record.id.replace(/^v2/, "v1"), old = [{ ...rest, id: id.replace(/\|none$/, "") }, { ...rest, id, chart: null }];
    await db.records("aiExplanations").bulkPut(old);
    expect(await explainService.latest(key, "Expert")).toBeNull();
    expect(await explainService.saved(key, "anthropic", "heavy", "Expert")).toBeNull();
    replies.push(good);
    const { record: again } = await explainService.explain({ key, facts, provider: "anthropic", tier: "heavy" });
    expect(await explainService.latest(key, "Expert")).toEqual(again);
    expect(await db.records("aiExplanations").bulkGet(old.map(row => row.id))).toEqual(old);
    expect(await db.records("aiExplanations").count()).toBe(3);
  });
  it("one given no chart's line (none could be found) suits every chart, after the chart's own", async () => {
    const chart = { chart: "Expert" as const, line: 3, of: 15, rule: "3 to a Royal Flush", agreesWithBestHold: true };
    replies.push(good, { ...good, summary: "With no chart's line." });
    const { record: expert } = await explainService.explain({ key, facts: explainFacts({ ...baseInput, chart }), provider: "anthropic", tier: "heavy" });
    await db.records("aiExplanations").update(expert.id, { createdAt: expert.createdAt - 1000 });
    const { record: plain } = await explainService.explain({ key, facts, provider: "anthropic", tier: "heavy" });
    for (const [player, id] of [["Beginner", plain.id], ["Expert", expert.id]] as const) {
      expect((await explainService.saved(key, "anthropic", "heavy", player))?.id).toBe(id);
      expect((await explainService.latest(key, player))?.id).toBe(id);
    }
  });
  it("retries when the reply gives a percentage of the bet as credits", async () => {
    replies.push({ ...good, why: "The royal adds 74.0 credits." }, good);
    const { calls } = await explainService.explain({ key, facts, provider: "anthropic", tier: "light" });
    expect(calls).toBe(2);
    expect(prompts[1]).toContain("Figures not in the DATA's units: 74.0 credits");
  });
  it("retries when the reply invents a number, then shows nothing if it does again", async () => {
    replies.push({ ...good, why: "A royal comes 1 in 1,000 draws." }, good);
    const { calls } = await explainService.explain({ key, facts, provider: "anthropic", tier: "light" });
    expect(calls).toBe(2);
    expect(prompts[1]).toContain("Numbers not in the DATA: 1,000");
    replies.push({ ...good, why: "Worth 12 credits." }, { ...good, why: "Worth 12 credits." });
    await expect(explainService.explain({ key, facts, provider: "anthropic", tier: "medium" }))
      .rejects.toThrow("The explanation didn't match the engine's numbers, so it isn't shown.");
    expect(await explainService.saved(key, "anthropic", "medium", "Beginner")).toBeNull();
    // Every call that ran was paid for, so all four are in the usage log.
    expect((await usageService.summary()).calls).toBe(4);
  });
});
