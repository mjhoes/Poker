import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeContext, analyzeHandFast, canonicalizeHand, parseHand, standardVariant } from "@perfect-draw/engine";
import type { GameAnalysis } from "@perfect-draw/engine";
import { analysisKey, getLibraryPayTable } from "@perfect-draw/paytables";
import { decisionSchema, newId, pairHistoryId } from "@perfect-draw/shared";
import type { Session } from "@perfect-draw/shared";
import { db, initializeDatabase, LocalDatabase, stamp } from "../src/data/db";
import { machineService } from "../src/services/machines";
import { walletService } from "../src/services/wallets";
import { sessionService } from "../src/services/sessions";
import { statsService } from "../src/services/statistics";
import { backupService } from "../src/services/backup";
import { StatsEngine } from "../src/worker/stats-engine";
import { countDecisions, rollupDecisions } from "../src/services/retention";
import * as client from "../src/worker/client";
import type { EngineAPI } from "../src/worker/engine-api";

const table = getLibraryPayTable("jacks-or-better-9-6");
const hand = parseHand("Ac Ad 3h 7s 9c");
const other = parseHand("2c 4d 7h 9s Tc");
const firstId = canonicalizeHand(hand).id, otherId = canonicalizeHand(other).id;
const vector = standardVariant.valueVector(table, 5, {});
const key = analysisKey(table.familyId, vector, 5);
const game = {
  engineVersion: "4.0.0", familyId: table.familyId, valueVector: vector, betCoins: 5, returnPct: 99.5,
  perHand: new Map([
    [firstId, { bestLabel: "PAIR_A", secondLabel: "DRAW5", weight: 24, bestMask: 3, secondMask: 0, ev: 7, secondEv: 2 }],
    [otherId, { bestLabel: "DRAW5", secondLabel: "OTHER_1", weight: 4, bestMask: 0, secondMask: 1, ev: 2, secondEv: 1 }],
  ]), variance: 19, hitFreq: 0.45, rankProbs: [],
} satisfies GameAnalysis;
beforeEach(async () => {
  await db.transaction("rw", db.tables, async () => { for (const table of db.tables) await table.clear(); });
  await initializeDatabase();
});
afterEach(() => vi.restoreAllMocks());
async function setup(coins = 5) {
  const wallet = await walletService.create({ name: "Statistics wallet", initialCents: 10000 });
  const machine = await machineService.save({ name: "Stats table", paytableId: table.id, coins, denominationCents: 25, defaultWalletId: wallet.id });
  const session = await sessionService.start({ machineId: machine.id, mode: "drill" });
  return { wallet, machine, session };
}
function decision(session: Session, options: { loss?: number; at?: number; correction?: boolean; other?: boolean; key?: string; deleted?: boolean; denomination?: number; coins?: number } = {}) {
  return decisionSchema.parse({
    id: newId(), ...stamp(), deletedAt: options.deleted ? Date.now() : null, sessionId: session.id,
    paytableId: table.id, analysisKey: options.key ?? key, canonicalHandId: options.other ? otherId : firstId,
    dealtCards: options.other ? other : hand, chosenMask: 0, bestMask: options.other ? 0 : 3,
    chosenEv: 7 - (options.loss ?? 1), bestEv: 7, evLoss: options.loss ?? 1,
    bestLabel: "ORIGINAL_ORDER_TIE_LABEL", chosenLabel: "DRAW5", gapToSecond: 1,
    decisionMs: 150, handIndexInSession: 1, msSinceSessionStart: 150, priorOutcome: null,
    createdAt: options.at ?? Date.now(), isCorrection: options.correction ?? false, coins: options.coins ?? session.machineSnapshot.coins,
    denominationCents: options.denomination ?? 25,
  });
}
describe("statistics worker and local service", () => {
  it("rolls old decisions into canonical local-day aggregates without changing reports or backup counts", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    const { session } = await setup();
    const old = now - 92 * 86_400_000;
    await db.records("decisions").bulkAdd([
      decision(session, { at: old, loss: 2 }), decision(session, { at: old + 1000, loss: 0 }),
      decision(session, { at: old + 2000, other: true, loss: 0.5 }),
      decision(session, { at: old + 3000, correction: true, loss: 0 }),
      decision(session, { at: now, loss: 0.25 }),
    ]);
    const engine = new StatsEngine(async () => game);
    const query = { paytableId: table.id, coins: 5, timeZone: "America/New_York" };
    const before = await engine.report(query);
    expect(await rollupDecisions(query.timeZone, (id, coins) => engine.game(id, coins), now)).toBe(4);
    expect(await db.records("decisions").count()).toBe(1);
    expect(await countDecisions()).toBe(5);
    const after = await engine.report(query);
    expect(after).toMatchObject({ n: before.n, errors: before.errors, evLostTotal: before.evLostTotal, excludedCorrections: before.excludedCorrections, trend: before.trend });
    for (const field of ["weightedN", "posteriorErrorRate", "asDrilledReturnPct", "realPlayWeightedReturnPct", "realPlayWeightedEstimatePct"] as const) expect(after[field]).toBeCloseTo(before[field]!, 12);
    expect((await db.records("dailyAggregates").toArray()).every(row => row.bestLabel !== "ORIGINAL_ORDER_TIE_LABEL")).toBe(true);
    expect(await rollupDecisions(query.timeZone, (id, coins) => engine.game(id, coins), now)).toBe(0);
    const backup = await backupService.export(), envelope = JSON.parse(backup);
    expect(envelope.tables.dailyAggregates.length).toBeGreaterThan(0);
    expect(envelope.tables.profile[0].prefs.lastBackupDecisionCount).toBe(5);
    await backupService.import(backup);
    expect(await countDecisions()).toBe(5);
    expect((await engine.report(query)).weightedN).toBeCloseTo(before.weightedN, 12);
    envelope.tables.dailyAggregates[0].errors = 9999;
    await expect(backupService.import(JSON.stringify(envelope))).rejects.toThrow();
    expect(await countDecisions()).toBe(5);
  });
  it("keeps a confusion pair's run of right answers through retention, and in backups (PR #18 review)", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    const { session } = await setup();
    const old = now - 92 * 86_400_000;
    // One mistake, then ten right, all old enough to archive; a mistake on another best hold doesn't touch the pair.
    await db.records("decisions").bulkAdd([
      decision(session, { at: old, loss: 2 }),
      ...Array.from({ length: 10 }, (_, i) => decision(session, { at: old + 1000 * (i + 1), loss: 0 })),
      decision(session, { at: old + 20_000, other: true, loss: 0.5 }),
      decision(session, { at: old + 21_000, correction: true, loss: 3 }), // a correction is never part of a run
    ]);
    const engine = new StatsEngine(async () => game);
    const pair = { correct: "PAIR_A", confusedWith: "DRAW5" };
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([10]);
    expect(await rollupDecisions("America/New_York", (id, coins) => engine.game(id, coins), now)).toBe(13);
    expect(await db.records("decisions").count()).toBe(0);
    // The archived mistake still counts in Statistics, and the pair is still fixed.
    expect((await engine.report({ paytableId: table.id, coins: 5, timeZone: "America/New_York" })).confusion)
      .toContainEqual(expect.objectContaining({ bestLabel: "PAIR_A", chosenLabel: "DRAW5" }));
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([10]);
    expect((await db.records("pairHistory").toArray()).map(row => [row.kind, row.bestLabel, row.secondLabel, row.recent.length])).toEqual([["confusion", "PAIR_A", "DRAW5", 10]]);
    // A backup carries it; a backup from before the table existed restores without it.
    const envelope = JSON.parse(await backupService.export());
    await backupService.import(JSON.stringify(envelope));
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([10]);
    delete envelope.tables.pairHistory;
    await backupService.import(JSON.stringify(envelope));
    expect(await db.records("pairHistory").count()).toBe(0);
    await backupService.import(JSON.stringify({ ...envelope, tables: { ...envelope.tables, pairHistory: JSON.parse(await backupService.export()).tables.pairHistory } }));
    // Archived and raw answers combine: a new mistake ends the run, and new right answers start one.
    await db.records("decisions").bulkAdd([decision(session, { at: now - 2000, loss: 1 }), decision(session, { at: now - 1000, loss: 0 })]);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([1]);
  });
  it("names a pair's extra cards from the hands saved: old mistakes, archived ones, and an archive that never kept them", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    const { session } = await setup();
    const id = canonicalizeHand(hand).id;
    const pairGame = { ...game, perHand: new Map(game.perHand).set(id, { ...game.perHand.get(id)!, bestLabel: "HP" }) } satisfies GameAnalysis;
    // Decisions as they've always been saved: the labels are the same, the holds aren't.
    const kept = (chosenMask: number, at: number, loss = 1) => ({ ...decision(session, { at, loss }), chosenLabel: "HP", chosenMask });
    const engine = new StatsEngine(async () => pairGame), query = { paytableId: table.id, coins: 5, timeZone: "America/New_York" };
    const row = async () => (await engine.report(query)).confusion.map(({ bestLabel, chosenLabel, n, errors, extras }) => ({ bestLabel, chosenLabel, n, errors, extras }));
    const old = now - 92 * 86_400_000;
    await db.records("decisions").bulkAdd([kept(0b00011, old, 0), kept(0b00111, old + 1000), kept(0b01011, now - 1000)]);
    // One row, keyed by its labels as before; a right answer adds nothing to the mistakes' extras.
    const expected = { bestLabel: "HP", chosenLabel: "HP", n: 3, errors: 2, extras: [[0, 1]] };
    expect(await row()).toEqual([expected]);
    await rollupDecisions(query.timeZone, (table, coins) => engine.game(table, coins), now);
    expect(await db.records("decisions").count()).toBe(1);
    expect(await row()).toEqual([expected]);
    // A second batch merges into the same day's row.
    await db.records("decisions").add(kept(0b01111, old + 2000));
    await rollupDecisions(query.timeZone, (table, coins) => engine.game(table, coins), now);
    expect(await db.records("dailyAggregates").count()).toBe(1);
    expect(await row()).toEqual([{ ...expected, n: 4, errors: 3, extras: [[0, 1], [0, 2]] }]);
    // A backup carries it. An archive (or a backup) from before still loads, and its pair's extras are then unknown.
    const envelope = JSON.parse(await backupService.export());
    await backupService.import(JSON.stringify(envelope));
    expect((await row())[0].extras).toHaveLength(2);
    delete envelope.tables.dailyAggregates[0].extras;
    await backupService.import(JSON.stringify(envelope));
    expect(await row()).toEqual([{ ...expected, n: 4, errors: 3, extras: undefined }]);
    await db.records("decisions").add(kept(0b00111, old + 3000));
    await rollupDecisions(query.timeZone, (table, coins) => engine.game(table, coins), now);
    expect(await row()).toEqual([{ ...expected, n: 5, errors: 4, extras: undefined }]);
  });
  it("archives a partial run so new right answers carry it on", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    const { session } = await setup();
    const old = now - 92 * 86_400_000;
    await db.records("decisions").bulkAdd([
      decision(session, { at: old, loss: 2 }), ...Array.from({ length: 3 }, (_, i) => decision(session, { at: old + 1000 * (i + 1), loss: 0 })),
    ]);
    const engine = new StatsEngine(async () => game);
    await rollupDecisions("America/New_York", (id, coins) => engine.game(id, coins), now);
    // A second rollup merges into the same row, keeping only the newest ten.
    await db.records("decisions").bulkAdd(Array.from({ length: 12 }, (_, i) => decision(session, { at: old + 10_000 + i, loss: 0 })));
    await rollupDecisions("America/New_York", (id, coins) => engine.game(id, coins), now);
    const [row] = await db.records("pairHistory").toArray();
    expect(row.recent).toHaveLength(10);
    expect(row.recent[0].at).toBe(old + 10_011);
    await db.records("decisions").bulkAdd([decision(session, { at: now - 1000, loss: 0 })]);
    // Runs are read up to the Weakness Trainer's 10; the archive keeps enough for that.
    expect(await engine.pairStreaks(table.id, 5, [{ correct: "PAIR_A", confusedWith: "DRAW5" }], 10)).toEqual([10]);
    expect(await engine.pairStreaks(table.id, 5, [{ correct: "PAIR_A", confusedWith: "DRAW5" }], 5)).toEqual([5]);
  });
  /*
   * The pair "low pair, but you drew to an inside straight" on three low pairs: two that offer the straight draw, one of
   * them as the runner-up, and one that doesn't.
   */
  const lowPairs = (() => {
    const row = (cards: string, secondLabel: string) => {
      const { id, hand } = canonicalizeHand(parseHand(cards)), { best, results } = analyzeHandFast(hand, vector, table.familyId);
      return [id, { bestLabel: best.label, secondLabel, weight: 12, bestMask: best.mask, secondMask: 0, ev: best.ev, secondEv: results[1].ev }] as const;
    };
    const rows = [row("5c 5d 6h 7s 9c", "OTHER_3"), row("5c 5d 8h Ts Kc", "OTHER_3"), row("6c 6d 7h 8s Tc", "4ST_inside_h0")];
    const [tempting, plain, runnerUp] = rows.map(([id]) => id);
    return { game: { ...game, perHand: new Map(rows) } satisfies GameAnalysis, tempting, plain, runnerUp, pair: { correct: "LP", confusedWith: "4ST_inside_h0" } };
  })();
  it("archives a pair's own hands: right answers that couldn't show the mistake neither count nor crowd out its run", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    const { session } = await setup();
    const { tempting, plain, runnerUp, pair } = lowPairs, engine = new StatsEngine(async () => lowPairs.game);
    let at = now - 95 * 86_400_000;
    const add = (canonicalHandId: number, count: number, loss = 0) => db.records("decisions").bulkAdd(
      Array.from({ length: count }, () => ({ ...decision(session, { at: at += 1000, loss }), canonicalHandId, chosenLabel: loss ? "4ST_inside_h0" : "LP" })));
    const rollup = () => rollupDecisions("America/New_York", (id, coins) => engine.game(id, coins), now);
    await add(tempting, 1, 2); await add(tempting, 4); await add(plain, 12);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([4]);
    await rollup();
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([4]);
    // A later batch without a miss carries the same pair on, and answers not yet archived add to it.
    await add(runnerUp, 2); await add(plain, 12);
    await rollup();
    expect(await db.records("decisions").count()).toBe(0);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([6]);
    at = now - 60_000;
    await add(plain, 12); await add(tempting, 3);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([9]);
    await add(runnerUp, 1);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([10]);
  });
  it("reads answers archived by runner-up only as far as they prove: a right one counts when its hand must be the pair's, a mistake when it may be", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    await setup();
    const { pair } = lowPairs, engine = new StatsEngine(async () => lowPairs.game);
    // As written before rows had a kind: every deal with the runner-up 4ST_inside_h0 is the pair's, only some with OTHER_3 are.
    const archive = async (secondLabel: string, oks: boolean[], from: number) => {
      const row = { paytableId: table.id, coins: 5, analysisKey: key, bestLabel: "LP", secondLabel };
      await db.table("pairHistory").put({ id: pairHistoryId(row), updatedAt: now, deletedAt: null, ...row, recent: oks.map((ok, i) => ({ at: from - 10 * i, ok })) });
    };
    const right = (count: number) => Array.from({ length: count }, () => true);
    await archive("OTHER_3", right(10), 1000);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([0]);
    await archive("4ST_inside_h0", right(10), 2000);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([10]);
    await archive("OTHER_3", [false, ...right(9)], 1955); // five of the pair's ten came after this mistake
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([5]);
    // A full row has dropped its older answers, and one may have been a mistake on the pair's hand: the run can't reach past it.
    await archive("OTHER_3", right(10), 2045); // its oldest is at 1955
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([5]);
    await archive("OTHER_3", right(9), 2045); // not full: that's all there was
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([10]);
    await archive("OTHER_3", [false, ...right(9)], 1955);
    // A backup from then (its rows have no kind) restores and reads the same.
    const envelope = JSON.parse(await backupService.export());
    for (const row of envelope.tables.pairHistory) delete row.kind;
    await backupService.import(JSON.stringify(envelope));
    expect((await db.records("pairHistory").toArray()).map(row => row.kind)).toEqual(["runner_up", "runner_up"]);
    expect(await engine.pairStreaks(table.id, 5, [pair], 10)).toEqual([5]);
  });
  it("records a prepared backup as exported only when asked, with the count of decisions it holds", async () => {
    const { session } = await setup();
    await db.records("decisions").bulkAdd([decision(session), decision(session), decision(session)]);
    const prefs = async () => (await db.records("profile").get("local"))!.prefs;
    const { text, snapshotCount } = await backupService.prepare();
    expect(snapshotCount).toBe(3);
    expect(JSON.parse(text).tables.decisions).toHaveLength(3);
    // Prepared but not yet saved or shared (or the share was cancelled): nothing is recorded.
    expect(await prefs()).toMatchObject({ lastBackupAt: null, lastBackupDecisionCount: 0 });
    // More decisions are made before the share goes through: the backup still holds only its 3.
    await db.records("decisions").bulkAdd([decision(session), decision(session)]);
    await backupService.markExported(snapshotCount);
    expect(await prefs()).toMatchObject({ lastBackupAt: expect.any(Number), lastBackupDecisionCount: 3 });
    // A download is saved as it's made, so export() records it at once.
    await backupService.export();
    expect((await prefs()).lastBackupDecisionCount).toBe(5);
  });
  it("keeps modes separate and merges successive batches in the same aggregate bucket", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    const { session, machine } = await setup();
    const free = await sessionService.start({ machineId: machine.id, mode: "free_play" });
    const old = now - 91 * 86_400_000;
    const engine = new StatsEngine(async () => game);
    const resolve = (id: string, coins: number) => engine.game(id, coins);
    await db.records("decisions").bulkAdd([decision(session, { at: old }), decision(free, { at: old, loss: 2 })]);
    await rollupDecisions("UTC", resolve, now);
    await db.records("decisions").add(decision(session, { at: old + 1, loss: 0.5 }));
    await rollupDecisions("UTC", resolve, now);
    expect(await db.records("dailyAggregates").count()).toBe(2);
    const drill = await engine.report({ paytableId: table.id, mode: "drill" });
    expect(drill).toMatchObject({ n: 2, errors: 2, evLostTotal: 1.5 });
    expect(await engine.report({ paytableId: table.id, mode: "free_play" })).toMatchObject({ n: 1, evLostTotal: 2 });
    expect(await engine.report({ paytableId: table.id, since: now - 86_400_000 })).toMatchObject({ n: 0 });
  });
  it("lists denominations, filters by one, and keeps archives without a denomination out of dollar views", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now);
    const { session } = await setup();
    const engine = new StatsEngine(async () => game);
    const old = now - 91 * 86_400_000;
    await db.records("decisions").bulkAdd([
      decision(session, { at: old, denomination: 100, loss: 2 }), decision(session, { loss: 1 }), decision(session, { loss: 0.5, denomination: 100 }),
    ]);
    await rollupDecisions("UTC", (id, coins) => engine.game(id, coins), now);
    expect((await db.records("dailyAggregates").toArray()).map(row => row.denominationCents)).toEqual([100]);
    const query = { paytableId: table.id, timeZone: "UTC" };
    expect(await engine.report(query)).toMatchObject({ n: 3, denominations: [25, 100], undenominatedArchived: 0 });
    expect(await engine.report({ ...query, denominationCents: 100 })).toMatchObject({ n: 2, evLostTotal: 2.5 });
    expect(await engine.report({ ...query, denominationCents: 25 })).toMatchObject({ n: 1, evLostTotal: 1 });
    // Buckets archived before denominations were tracked stay in the totals but never in a dollar view.
    const [archived] = await db.records("dailyAggregates").toArray();
    const { denominationCents: _dropped, ...legacy } = archived;
    await db.records("dailyAggregates").put({ ...legacy, bucketKey: JSON.stringify(JSON.parse(legacy.bucketKey).slice(0, -1)) });
    expect(await engine.report(query)).toMatchObject({ n: 3, denominations: [25, 100], undenominatedArchived: 1 });
    expect(await engine.report({ ...query, denominationCents: 100 })).toMatchObject({ n: 1, evLostTotal: 0.5 });
  });
  it("reports a session that changed its bet under each decision's own coin count", async () => {
    const { session } = await setup();
    const twoCoinKey = analysisKey(table.familyId, standardVariant.valueVector(table, 2, {}), 2);
    await db.records("decisions").bulkAdd([decision(session, { loss: 1 }), decision(session, { coins: 2, key: twoCoinKey, loss: 0.5 })]);
    const engine = new StatsEngine(async () => game);
    expect(await engine.report({ paytableId: table.id, coins: 5 })).toMatchObject({ n: 1, evLostTotal: 1, excludedIncompatible: 0 });
    expect(await engine.report({ paytableId: table.id, coins: 2 })).toMatchObject({ n: 1, evLostTotal: 0.5, excludedIncompatible: 0 });
  }, 30_000); // Computes a full two-coin game, which can exceed Vitest's 5 s default on a busy CI runner.
  it("atomically retains raw rows on a write failure or a changed preparation snapshot", async () => {
    const { session } = await setup();
    const now = Date.now(), row = decision(session, { at: now - 91 * 86_400_000 });
    await db.records("decisions").add(row);
    const engine = new StatsEngine(async () => game);
    const remove = vi.spyOn(db.records("decisions"), "bulkDelete").mockRejectedValueOnce(new Error("disk full"));
    await expect(rollupDecisions("UTC", (id, coins) => engine.game(id, coins), now)).rejects.toThrow("disk full");
    expect(await db.records("decisions").count()).toBe(1);
    expect(await db.records("dailyAggregates").count()).toBe(0);
    remove.mockRestore();
    await expect(rollupDecisions("UTC", async (id, coins) => {
      await db.records("decisions").update(row.id, { evLoss: 2 });
      return engine.game(id, coins);
    }, now)).rejects.toThrow("History changed");
    expect(await db.records("decisions").get(row.id)).toMatchObject({ evLoss: 2 });
    expect(await db.records("dailyAggregates").count()).toBe(0);
  });
  it("uses canonical optimal categories and multiplicity frequencies without changing saved labels", async () => {
    const { session } = await setup();
    const original = decision(session);
    await db.records("decisions").bulkAdd([original, decision(session, { other: true, loss: 0 })]);
    const loader = vi.fn(async () => game);
    const worker = new StatsEngine(loader);
    const report = await worker.report({ paytableId: table.id });
    expect(report).toMatchObject({ n: 2, errors: 1, coins: 5, frequencyCoverage: 1 });
    expect(report.categories.find(row => row.label === "PAIR_A")?.frequency).toBeCloseTo(24 / 28);
    expect(report.realPlayWeightedReturnPct).toBeCloseTo(99.5 - 100 * (24 / 28) / 5);
    expect((await db.records("decisions").get(original.id))?.bestLabel).toBe("ORIGINAL_ORDER_TIE_LABEL");
    await worker.report({ paytableId: table.id });
    expect(loader).toHaveBeenCalledOnce();
  });
  it("groups context's difficulty adjustment by canonical category, not the saved label", async () => {
    // Every decision is saved with one original-order label, but the hands are two canonical categories: PAIR_A (hard
    // here) and DRAW5 (easy). Within each, speed changes nothing; grouping by the saved label would blame fast decisions.
    const { session } = await setup();
    const start = Date.now() - 3_600_000;
    const rows = [
      ...[[200, 60, 800], [100, 30, 6000]].map(([count, mistakes, ms]) => ({ count, mistakes, ms, other: false })),
      ...[[100, 2, 800], [200, 4, 6000]].map(([count, mistakes, ms]) => ({ count, mistakes, ms, other: true })),
    ].flatMap(({ count, mistakes, ms, other }) => Array.from({ length: count }, (_, index) => ({
      ...decision(session, { other, loss: Math.floor((index + 1) * mistakes / count) > Math.floor(index * mistakes / count) ? 1 : 0 }),
      decisionMs: ms,
    }))).map((row, index) => ({ ...row, createdAt: start + index * 1000 }));
    await db.records("decisions").bulkAdd(rows);
    const report = await new StatsEngine(async () => game).report({ paytableId: table.id });
    const canonical = analyzeContext(rows.map(row => ({
      sessionId: row.sessionId, paytableId: row.paytableId, createdAt: row.createdAt, bestLabel: row.canonicalHandId === otherId ? "DRAW5" : "PAIR_A",
      evLoss: row.evLoss, decisionMs: row.decisionMs, handIndexInSession: row.handIndexInSession, priorOutcome: row.priorOutcome,
      firstAnswer: true, mode: "drill" as const, switcherSession: false, inScope: true,
    })));
    expect(report.context).toEqual(canonical);
    expect(report.context.factors.find(factor => factor.id === "decision_time")!.buckets.every(bucket => !bucket.counts)).toBe(true);
  });
  it("filters dates, modes, coins, deleted records and baselines while preserving correction counts", async () => {
    const { session, machine } = await setup();
    const free = await sessionService.start({ machineId: machine.id, mode: "free_play" });
    const short = await setup(1);
    const now = Date.now(), day = 86_400_000;
    await db.records("decisions").bulkAdd([
      decision(session, { at: now - 5 * day }), decision(session, { other: true, loss: 0 }),
      decision(session, { correction: true, loss: 0 }), decision(session, { key: "f".repeat(64) }),
      decision(session, { deleted: true }), decision(free, { loss: 2 }), decision(short.session),
    ]);
    const worker = new StatsEngine(async () => game);
    const report = await worker.report({ paytableId: table.id, since: now - 2 * day, mode: "drill" });
    expect(report).toMatchObject({ n: 1, errors: 0, excludedCorrections: 1, excludedIncompatible: 1 });
    expect(report.realPlayWeightedReturnPct).toBeNull();
    const old = await worker.report({ paytableId: table.id, until: now - 3 * day, mode: "drill" });
    expect(old).toMatchObject({ n: 1, errors: 1, excludedCorrections: 0 });
  });
  it("validates category training before opening a session and persists the exact focus in backups", async () => {
    const { machine } = await setup();
    const validateTraining = vi.fn(async () => key);
    vi.spyOn(client, "engineClient").mockReturnValue({ validateTraining } as unknown as EngineAPI);
    const focused = await statsService.train({ machineId: machine.id, label: "PAIR_A" });
    expect(validateTraining).toHaveBeenCalledWith(table.id, 5, "PAIR_A");
    expect(focused.mode).toBe("drill");
    expect(focused.trainingFocus).toEqual({ label: "PAIR_A", analysisKey: key });
    expect(await db.records("walletLedger").count()).toBe(1); // Only the opening top-up.
    const backup = await backupService.export();
    await sessionService.close(focused.id);
    await backupService.import(backup);
    const restored = (await sessionService.list()).find(row => row.id === focused.id)!;
    expect(restored.trainingFocus).toEqual(focused.trainingFocus);
    expect(restored.status).toBe("active");
  });
  it("rejects nonexistent targets and stale machine terms instead of silently changing the drill", async () => {
    const { machine } = await setup();
    const worker = new StatsEngine(async () => game);
    await expect(worker.validateTraining(table.id, 5, "MISSING")).rejects.toThrow(/No hands/);
    await expect(worker.validateTraining(table.id, 5, "PAIR_A")).resolves.toBe(key);
    vi.spyOn(client, "engineClient").mockReturnValue({
      validateTraining: async () => {
        await machineService.save({ ...machine, coins: 1 }, machine.id);
        return key;
      },
    } as unknown as EngineAPI);
    await expect(statsService.train({ machineId: machine.id, label: "PAIR_A" })).rejects.toThrow(/terms changed/);
    expect(await db.records("sessions").count()).toBe(1);
  });
  it("rejects malformed query inputs before creating a worker", async () => {
    const spy = vi.spyOn(client, "engineClient");
    await expect(statsService.report({ paytableId: table.id, coins: 0 })).rejects.toThrow();
    await expect(statsService.report({ paytableId: table.id, since: 2, until: 1 })).rejects.toThrow(/Start date/);
    expect(spy).not.toHaveBeenCalled();
  });
  it("upgrades existing IndexedDB data without deleting decisions", async () => {
    const { session } = await setup();
    const row = decision(session);
    const name = `stats-upgrade-${newId()}`;
    const stores = Object.fromEntries(db.tables.map(store => [
      store.name, [store.schema.primKey.src, ...store.schema.indexes.filter(index =>
        store.name !== "decisions" || !["paytableId", "analysisKey"].includes(index.name)).map(index => index.src)].join(","),
    ]));
    const old = new Dexie(name); old.version(1).stores(stores);
    await old.table("decisions").add(row); old.close();
    const upgraded = new LocalDatabase(name);
    try {
      await upgraded.open();
      expect(upgraded.verno).toBe(8);
      expect(await upgraded.records("decisions").get(row.id)).toEqual(row);
      expect(await upgraded.records("decisions").where("paytableId").equals(table.id).count()).toBe(1);
    } finally { upgraded.close(); await upgraded.delete(); }
  });
});
