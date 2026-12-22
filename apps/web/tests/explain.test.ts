import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeHandFast, parseHand, standardVariant } from "@perfect-draw/engine";
import { getLibraryPayTable } from "@perfect-draw/paytables";
import { aiExplanationSchema } from "@perfect-draw/shared";
import { db, initializeDatabase } from "../src/data/db";
import { checkNumbers, comparisonKey, EXPLAIN_PROMPT_VERSION, explainFacts, factNumbers } from "../src/ai/explain-facts";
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
  comparison, summary: comparisonSummary(comparison, { a: "The best hold", b: "Your hold" }),
};
const facts = explainFacts(baseInput);

describe("the facts the model is given", () => {
  it("are the engine's comparison, formatted as the app shows it", () => {
    expect(facts.units).toContain("credits per line at this bet (5 coins per line)");
    expect(facts.hand).toEqual(["A♥", "K♥", "Q♥", "7♥", "7♣"]);
    expect(facts.bestHold).toMatchObject({ keep: "A♥ K♥ Q♥", name: "3 to a Royal Flush", possibleDraws: 1081 });
    expect(facts.comparedHold).toMatchObject({ who: "Your hold", keep: "7♥ 7♣" });
    expect(facts.bestHoldIsWorthMoreBy).toBe(comparison.delta.toFixed(3));
    const royal = facts.finalHands.find(row => row.hand === "Royal Flush")!;
    expect(royal).toMatchObject({ paysAtThisBet: 4000, bestHold: { chance: "1 in 1,081", value: "3.70" }, comparedHold: { chance: "—", value: "0.00" }, deciding: true });
  });
  it("include the strategy chart's line when it is known, and its numbers become allowed", () => {
    const withChart = explainFacts({ ...baseInput, chart: { chart: "Expert", line: 9, of: 47, rule: "3 to a Royal Flush", agreesWithBestHold: true } });
    expect(withChart.strategyChart).toEqual({ chart: "Expert", line: 9, of: 47, rule: "3 to a Royal Flush", agreesWithBestHold: true });
    expect(checkNumbers("On the Expert chart, line 9 of 47 picks it.", factNumbers(withChart))).toEqual([]);
    expect("strategyChart" in facts).toBe(false);
  });
  it("list every number they contain, including card ranks and counts inside names", () => {
    const numbers = factNumbers(facts);
    for (const n of [4000, 1081, 3.7, 7, 3, 5]) expect(numbers).toContain(n);
  });
  it("key a comparison by hand, table, bet and both holds", () => {
    expect(comparisonKey({ hand, paytableId: table.id, coins: 5, bestMask: royalDraw, otherMask: sevens })).toBe(`${hand.join(".")}|${table.id}|5|7|24`);
  });
});

describe("the number check", () => {
  const allowed = factNumbers(facts);
  it("accepts the data's numbers however they are formatted", () => {
    expect(checkNumbers("The royal comes 1 in 1,081 draws (or 1 in 1081) and is worth 3.70, about 3.7 credits.", allowed)).toEqual([]);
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
    expect(checkNumbers("That is worth 4 credits.", allowed.filter(n => n !== 4))).toEqual(["4"]);
    expect(checkNumbers("It wins 63% of the time and 63% again.", allowed)).toEqual(["63"]);
  });
});

describe("explaining a comparison", () => {
  const good = { summary: "Keep A♥ K♥ Q♥: the royal draw is worth far more.", why: "A royal comes 1 in 1,081 draws and adds 3.70.", howToRemember: "Three to a royal beats a low pair.", commonMistake: "Holding the pair of 7s because it already pays nothing." };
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
  /** A saved explanation as it was before charts were recorded: none in the row or in its ID. */
  const saveOlder = async (olderKey: string) => {
    replies.push(good);
    const { chart: _chart, ...record } = (await explainService.explain({ key: olderKey, facts, provider: "anthropic", tier: "heavy" })).record;
    await db.records("aiExplanations").delete(record.id);
    const older = aiExplanationSchema.parse({ ...record, id: `v${EXPLAIN_PROMPT_VERSION}|${record.provider}|${record.model}|${olderKey}` });
    await db.records("aiExplanations").put(older);
    return older;
  };
  it("one saved before charts were recorded counts as Expert's at max bet, and as no chart's below it", async () => {
    const older = await saveOlder(key);
    expect(await explainService.saved(key, "anthropic", "heavy", "Expert")).toEqual(older);
    expect(await explainService.saved(key, "anthropic", "heavy", "Beginner")).toBeNull();
    expect(await explainService.latest(key, "Beginner")).toBeNull();
    const oneCoin = comparisonKey({ hand, paytableId: table.id, coins: 1, bestMask: royalDraw, otherMask: sevens });
    const plain = await saveOlder(oneCoin);
    expect(await explainService.saved(oneCoin, "anthropic", "heavy", "Beginner")).toEqual(plain);
    expect(await explainService.latest(oneCoin, "Beginner")).toEqual(plain);
    // Asked again below max bet, the new one is what reopens.
    await db.records("aiExplanations").update(plain.id, { createdAt: plain.createdAt - 1000 });
    replies.push({ ...good, summary: "Asked again." });
    const again = (await explainService.explain({ key: oneCoin, facts, provider: "anthropic", tier: "heavy" })).record;
    expect(await explainService.saved(oneCoin, "anthropic", "heavy", "Beginner")).toEqual(again);
  });
  it("one given no chart's line (none could be found) replaces neither an older one nor a chart's", async () => {
    const older = await saveOlder(key);
    replies.push({ ...good, summary: "With no chart's line." });
    const plain = (await explainService.explain({ key, facts, provider: "anthropic", tier: "heavy" })).record;
    expect(plain.chart).toBeNull();
    expect(await db.records("aiExplanations").get(older.id)).toEqual(older);
    // It quotes no chart, so it suits a player on Beginner; on Expert, the one with that chart's line still comes first.
    expect(await explainService.saved(key, "anthropic", "heavy", "Beginner")).toEqual(plain);
    expect(await explainService.latest(key, "Beginner")).toEqual(plain);
    expect(await explainService.saved(key, "anthropic", "heavy", "Expert")).toEqual(older);
    expect(await explainService.latest(key, "Expert")).toEqual(older);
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
