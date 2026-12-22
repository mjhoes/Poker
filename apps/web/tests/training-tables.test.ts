import "fake-indexeddb/auto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { analyzeHand, analyzeHandFast, canonicalizeHand, cardRank, extraCards, pairHands, parseHand, standardVariant, unpackHand } from "@perfect-draw/engine";
import type { GameHandResult } from "@perfect-draw/engine";
import { getLibraryPayTable } from "@perfect-draw/paytables";
import { loadPrecomputedAnalysis, loadPrecomputedManifest } from "@perfect-draw/precomputed";
import { db, initializeDatabase } from "../src/data/db";
import { StatsEngine } from "../src/worker/stats-engine";

/*
 * Review cards are kept per game family, but a category that is a best hold on one pay table need not be on another of
 * the same game. With the real NSUD and Full-Pay Deuces Wild analyses: the table says which categories it can deal, and
 * a strict (review) target never falls back to an unrelated hand.
 */
const assets = fileURLToPath(new URL("../../../packages/precomputed/assets/", import.meta.url));
const fromDisk = (async (url: string) => new Response(await readFile(assets + url.split("/").pop()))) as unknown as typeof fetch;
const nsud = getLibraryPayTable("deuces-wild-nsud"), fullPay = getLibraryPayTable("deuces-wild-full-pay");
let engine: StatsEngine;
beforeAll(async () => {
  await db.transaction("rw", db.tables, async () => { for (const table of db.tables) await table.clear(); });
  await initializeDatabase();
  const manifest = await loadPrecomputedManifest({ fetch: fromDisk });
  engine = new StatsEngine(id => loadPrecomputedAnalysis(id, manifest, { fetch: fromDisk }));
}, 60_000);

describe("which review cards a table can deal", () => {
  it("lists a table's best-hold categories: D0_2P is one on NSUD but never on Full-Pay Deuces Wild", async () => {
    expect(await engine.trainableLabels(nsud.id, 5)).toContain("D0_2P");
    const onFullPay = await engine.trainableLabels(fullPay.id, 5);
    expect(onFullPay).not.toContain("D0_2P");
    expect(onFullPay).toContain("D0_HP");
  }, 60_000);
  it("deals the asked-for category, and a strict target refuses rather than deal any other hand", async () => {
    expect((await engine.prepareDeal(nsud.id, 5, { labels: ["D0_2P"], strict: true })).best.label).toBe("D0_2P");
    await expect(engine.prepareDeal(fullPay.id, 5, { labels: ["D0_2P"], strict: true })).rejects.toThrow("isn't a best hold on this table");
    // The Weakness Trainer's targets may still fall back to a real hand.
    expect((await engine.prepareDeal(fullPay.id, 5, { labels: ["D0_2P"] })).best.label).not.toBe("D0_2P");
  }, 60_000);
});

describe("today's review and the Weakness Trainer", () => {
  it("catalogs a table's categories: how often each is the best hold and what a mistake on it costs", async () => {
    const catalog = await engine.labelCatalog(nsud.id, 5);
    expect(catalog.map(item => item.label)).toEqual(await engine.trainableLabels(nsud.id, 5));
    expect(catalog.reduce((sum, item) => sum + item.frequency, 0)).toBeCloseTo(1, 9);
    expect(catalog.every(item => item.meanGap >= 0 && item.frequency > 0)).toBe(true);
    expect(catalog.some(item => item.meanGap > 0.1)).toBe(true);
  }, 60_000);
  it("counts a confusion pair's run of right answers on its own hands, newest first", async () => {
    const { key, analysis } = await engine.game(nsud.id, 5);
    const rows = [...analysis.perHand].filter(([, row]) => row.bestLabel !== row.secondLabel);
    // A best hold whose runner-up varies: one hand where it's this pair, another of the same best hold without the other hold.
    const seconds = new Map<string, Set<string>>();
    for (const [, row] of rows) seconds.set(row.bestLabel, (seconds.get(row.bestLabel) ?? new Set()).add(row.secondLabel));
    const [pairHand, pairRow] = rows.find(([, row]) => seconds.get(row.bestLabel)!.size > 1)!;
    const pair = { correct: pairRow.bestLabel, confusedWith: pairRow.secondLabel };
    const other = rows.find(([id, row]) => row.bestLabel === pairRow.bestLabel && !pairHands(analysis).includes(id, pair))!;
    let at = 1;
    const put = (canonicalHandId: number, mistake: boolean, over: Record<string, unknown> = {}) => db.table("decisions").put({
      id: crypto.randomUUID(), updatedAt: at, deletedAt: null, paytableId: nsud.id, coins: 5, analysisKey: key, canonicalHandId,
      evLoss: mistake ? 0.5 : 0, isCorrection: false, attemptIndex: 0, createdAt: at++, ...over,
    });
    await put(pairHand, true);
    for (let index = 0; index < 3; index++) await put(pairHand, false);
    await put(other[0], true); // the same best hold, but the other hold can't be held: not this pair's hand
    await put(pairHand, true, { isCorrection: true, attemptIndex: 1 }); // a correction, not a first answer
    await put(pairHand, true, { coins: 1 }); // another bet
    expect(await engine.pairStreaks(nsud.id, 5, [pair], 10)).toEqual([3]);
    expect(await engine.pairStreaks(nsud.id, 5, [pair], 2)).toEqual([2]);
    // A dealt hand belongs to the same pairs, by the same rule: what the live run updates is what the run read counts.
    expect(await engine.pairHits(nsud.id, 5, pairHand, [pair])).toEqual([true]);
    expect(await engine.pairHits(nsud.id, 5, other[0], [pair])).toEqual([false]);
    const unrelated = rows.find(([, row]) => row.bestLabel !== pairRow.bestLabel)!;
    expect(await engine.pairHits(nsud.id, 5, unrelated[0], [pair])).toEqual([false]);
  }, 60_000);
});

/*
 * A pair's hands are the deals that can show its mistake: its best hold is best, and the hold chosen instead is there to
 * choose and costs EV. "Low pair, but you drew to an inside straight" is never the runner-up on 9/6 Jacks, so ten low pairs
 * without a straight draw used to mark it fixed.
 */
describe("canonical best holds", () => {
  it("name a tied hand as Statistics does, whatever name its answer was saved under", async () => {
    // Two four-card straights tie on this deal; the one named first depends on the order the cards came in.
    const vector = standardVariant.valueVector(nsud, 5, {});
    const { analysis } = await engine.game(nsud.id, 5);
    let found = 0;
    for (const [id, row] of analysis.perHand) {
      if (row.ev - row.secondEv > 1e-9 || row.bestLabel === row.secondLabel) continue;
      const reversed = analyzeHandFast([...unpackHand(id)].reverse() as never, vector, nsud.familyId);
      if (reversed.best.label === row.bestLabel) continue;
      expect(await engine.canonicalLabels(nsud.id, 5, [id, id])).toEqual([row.bestLabel]);
      if (++found === 3) break;
    }
    expect(found).toBe(3);
  }, 60_000);
});

describe("a confusion pair's hands", () => {
  const jacks = getLibraryPayTable("jacks-or-better-9-6");
  const pair = { correct: "LP", confusedWith: "4ST_inside_h0" };
  const id = (cards: string) => canonicalizeHand(parseHand(cards)).id;
  // Pair of fives with 5-6-7-9 (an inside straight) and without one; and a pair of jacks, another best hold.
  const tempting = id("5c 5d 6h 7s 9c"), plain = id("5c 5d 8h Ts Kc"), other = id("Jc Jd 6h 7s 9c");
  it("are only the deals where the wrong hold is there to choose, and deals for the pair are only those", async () => {
    expect(await Promise.all([tempting, plain, other].map(hand => engine.pairHits(jacks.id, 5, hand, [pair])))).toEqual([[true], [false], [false]]);
    for (const coins of [5, 1]) for (let i = 0; i < 8; i++) {
      const deal = await engine.prepareDeal(jacks.id, coins, { labels: ["LP"], pairs: [pair] });
      expect(deal.best.label).toBe("LP");
      const wrong = deal.results.filter(row => row.label.split("|")[0] === pair.confusedWith);
      expect(wrong.some(row => deal.best.ev - row.ev > 1e-9)).toBe(true);
    }
  }, 60_000);
  it("don't include hands without the temptation in its run, however many are answered right", async () => {
    const { key } = await engine.game(jacks.id, 5);
    let at = 1;
    const put = (canonicalHandId: number, mistake: boolean) => db.table("decisions").put({
      id: crypto.randomUUID(), updatedAt: at, deletedAt: null, paytableId: jacks.id, coins: 5, analysisKey: key, canonicalHandId,
      evLoss: mistake ? 0.5 : 0, isCorrection: false, attemptIndex: 0, createdAt: at++,
    });
    await put(tempting, true);
    for (let i = 0; i < 12; i++) await put(plain, false);
    expect(await engine.pairStreaks(jacks.id, 5, [pair], 10)).toEqual([0]);
    await put(plain, true); // another mistake on a low pair says nothing about this one
    for (let i = 0; i < 10; i++) { expect(await engine.pairStreaks(jacks.id, 5, [pair], 10)).toEqual([i]); await put(tempting, false); }
    expect(await engine.pairStreaks(jacks.id, 5, [pair], 10)).toEqual([10]);
  }, 60_000);
  it("of one category (a kicker kept with the pair) are every hand of it: a kicker is always there to keep", async () => {
    const kicker = { correct: "LP", confusedWith: "LP" }, { key } = await engine.game(jacks.id, 5);
    expect(await Promise.all([tempting, plain, other].map(hand => engine.pairHits(jacks.id, 5, hand, [kicker])))).toEqual([[true], [true], [false]]);
    for (let i = 0; i < 8; i++) {
      const deal = await engine.prepareDeal(jacks.id, 5, { labels: ["LP"], pairs: [kicker] });
      const mistakes = deal.results.filter(row => row.label === "LP" && deal.best.ev - row.ev > 1e-9);
      // The best hold is the bare pair, and each mistake of that name keeps it with one or two more cards.
      expect([deal.best.label, extraCards("LP", deal.best.mask)]).toEqual(["LP", 0]);
      expect(mistakes.map(row => extraCards("LP", row.mask)).sort()).toEqual([1, 1, 1, 2, 2, 2]);
      expect(mistakes.every(row => (row.mask & deal.best.mask) === deal.best.mask)).toBe(true);
    }
    const saved = await db.table("decisions").toArray();
    await db.table("decisions").clear();
    let at = 1;
    const put = (canonicalHandId: number, mistake: boolean) => db.table("decisions").put({
      id: crypto.randomUUID(), updatedAt: at, deletedAt: null, paytableId: jacks.id, coins: 5, analysisKey: key, canonicalHandId,
      evLoss: mistake ? 0.5 : 0, isCorrection: false, attemptIndex: 0, createdAt: at++,
    });
    await put(plain, false); await put(plain, true); await put(tempting, false); await put(other, true); await put(plain, false);
    expect(await engine.pairStreaks(jacks.id, 5, [kicker], 10)).toEqual([2]);
    await db.table("decisions").clear(); await db.table("decisions").bulkPut(saved);
  }, 60_000);
  it("carries runs on from the last read, and reads history afresh when it was replaced or an answer landed out of order", async () => {
    const saved = await db.table("decisions").toArray(), { key } = await engine.game(jacks.id, 5);
    const fresh = () => new StatsEngine(async () => (await engine.game(jacks.id, 5)).analysis).pairStreaks(jacks.id, 5, [pair], 10);
    const put = (createdAt: number, mistake: boolean) => db.table("decisions").put({
      id: crypto.randomUUID(), updatedAt: 0, deletedAt: null, paytableId: jacks.id, coins: 5, analysisKey: key, canonicalHandId: tempting,
      evLoss: mistake ? 0.5 : 0, isCorrection: false, attemptIndex: 0, createdAt,
    });
    const cursor = vi.spyOn(Object.getPrototypeOf(db.table("decisions").toCollection()), "each");
    const run = async () => { cursor.mockClear(); const [streak] = await engine.pairStreaks(jacks.id, 5, [pair], 10); return { streak, walked: cursor.mock.calls.length > 0 }; };
    await run();
    await put(100, true); await put(101, false);
    expect(await run()).toEqual({ streak: 1, walked: false });
    await put(102, false); await put(103, false);
    expect(await run()).toEqual({ streak: 3, walked: false });
    // The clock was set back: this mistake sorts between answers already read.
    await put(102.5, true);
    expect(await run()).toEqual({ streak: 1, walked: true });
    expect(await fresh()).toEqual([1]);
    // A backup is restored over it.
    await db.table("decisions").clear(); await db.table("decisions").bulkPut(saved);
    expect((await run()).streak).toBe((await fresh())[0]);
    cursor.mockRestore();
  }, 60_000);
  it("keep each table's own run, even when two tables pay the same at a bet and so share an analysis", async () => {
    // Say a progressive: 9/6 with a bigger royal, which only 5 coins win. Played for 1 coin, the two are the same game.
    const twin = { ...(await db.table("paytables").get(jacks.id)), id: [...jacks.id].reverse().join("") };
    await db.table("paytables").put(twin);
    const { key, analysis } = await engine.game(jacks.id, 1);
    expect((await engine.game(twin.id, 1)).analysis).toBe(analysis);
    const put = (paytableId: string, createdAt: number, mistake: boolean) => db.table("decisions").put({
      id: crypto.randomUUID(), updatedAt: 0, deletedAt: null, paytableId, coins: 1, analysisKey: key, canonicalHandId: tempting,
      evLoss: mistake ? 0.5 : 0, isCorrection: false, attemptIndex: 0, createdAt,
    });
    for (let i = 0; i < 11; i++) await put(jacks.id, 1000 + i, false);
    await put(twin.id, 2000, false); await put(twin.id, 2001, true);
    const runs = async (id: string) => (await engine.pairStreaks(id, 1, [pair], 10))[0];
    expect([await runs(jacks.id), await runs(twin.id), await runs(jacks.id)]).toEqual([10, 0, 10]);
    await put(twin.id, 2002, false); // carried on from the last read, on its own table only
    expect([await runs(twin.id), await runs(jacks.id)]).toEqual([1, 10]);
    await db.table("decisions").where("paytableId").equals(twin.id).delete(); await db.table("paytables").delete(twin.id);
  }, 60_000);
  it("no deal shows: the pair has no run (never fixed) and nothing is dealt in its name", async () => {
    const never = [{ correct: "LP", confusedWith: "NOT_A_HOLD" }, { correct: "NOT_A_HOLD", confusedWith: "LP" }, { correct: "DRAW5", confusedWith: "LP" }];
    expect(await engine.pairStreaks(jacks.id, 5, [...never, pair], 10)).toEqual([null, null, null, 10]);
    expect(await engine.pairHits(jacks.id, 5, plain, never)).toEqual([false, false, false]);
    // An ordinary hand is dealt instead: over 12 of them, not all low pairs.
    const deals = [];
    for (let i = 0; i < 12; i++) deals.push(await engine.prepareDeal(jacks.id, 5, { labels: ["LP"], pairs: [never[0]] }));
    expect(deals.some(deal => deal.best.label !== "LP")).toBe(true);
  }, 60_000);
});

describe("Pay Table Switcher deals", () => {
  it("measures how often two tables' best holds differ, and deals hands where they do", async () => {
    const jacks = getLibraryPayTable("jacks-or-better-9-6"), eightFive = getLibraryPayTable("jacks-or-better-8-5");
    const [{ differPct }] = await engine.switcherDiffer(jacks.id, [eightFive.id], 5);
    expect(differPct).toBeGreaterThan(0.01);
    expect(differPct).toBeLessThan(10);
    expect((await engine.switcherDiffer(nsud.id, [fullPay.id], 5))[0].differPct).toBeGreaterThan(differPct); // deuces tables differ more
    await expect(engine.switcherDiffer(jacks.id, [nsud.id], 5)).rejects.toThrow("same game");
    for (let round = 0; round < 5; round++) {
      const mine = await engine.switcherDeal(jacks.id, [eightFive.id], 5, true);
      const theirs = analyzeHand(mine.hand, standardVariant.valueVector(eightFive, 5, {}), "jacks_or_better");
      // The 9/6 best hold is strictly worse on 8/5 (not a tie).
      expect(theirs.results.find(hold => hold.mask === mine.best.mask)!.ev).toBeLessThan(theirs.best.ev - 1e-9);
    }
  }, 120_000);
});

describe("Pay Table Switcher ties", () => {
  it("doesn't count a deal as different when a third tied hold is best on both tables (PR #10 review)", async () => {
    // Double Double Bonus 9/6 against a same-game table that pays only the royal: on Jc Kd Ah 4s 7s the royal-only
    // table ties J, K and A alone, and its stored result happens to keep J and K; DDB's best is the A alone.
    const ddb = getLibraryPayTable("double-double-bonus-9-6");
    const royalOnly = { ...ddb, pays: Object.fromEntries(Object.entries(ddb.pays).map(([rank, row]) => [rank, rank === "ROYAL_FLUSH" ? row : [0, 0, 0, 0, 0]])) };
    const { id, hand } = canonicalizeHand(parseHand("Jc Kd Ah 4s 7s"));
    const maskOf = (rank: number) => 1 << hand.findIndex(card => cardRank(card) === rank);
    const stored = (values: readonly number[], keep?: [number, number]): GameHandResult => {
      const results = [...analyzeHandFast(hand, values, ddb.familyId).results].sort((a, b) => b.ev - a.ev);
      const [first, second] = keep ? keep.map(mask => results.find(row => row.mask === mask)!) : results;
      return { weight: 1, bestMask: first.mask, secondMask: second.mask, bestLabel: first.label, secondLabel: second.label, ev: first.ev, secondEv: second.ev };
    };
    const royalValues = standardVariant.valueVector(royalOnly as never, 5, {}), ddbValues = standardVariant.valueVector(ddb, 5, {});
    const mine = stored(royalValues, [maskOf(9), maskOf(11)]), theirs = stored(ddbValues);
    expect(theirs.bestMask).toBe(maskOf(12));
    const fixtures = {
      royal: { key: "royal", analysis: { familyId: ddb.familyId, valueVector: royalValues, perHand: new Map([[id, mine]]) } },
      ddb: { key: "ddb", analysis: { familyId: ddb.familyId, valueVector: ddbValues, perHand: new Map([[id, theirs]]) } },
    };
    const switcher = new StatsEngine(async () => { throw new Error("unused"); });
    vi.spyOn(switcher, "game").mockImplementation(async table => fixtures[table as "royal" | "ddb"] as never);
    expect(await switcher.switcherDiffer("royal", ["ddb"], 5)).toEqual([{ paytableId: "ddb", differPct: 0 }]);
  });
});

