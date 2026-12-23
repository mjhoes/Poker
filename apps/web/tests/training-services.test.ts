import "fake-indexeddb/auto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeHandFast, canonicalizeHand, clearSubsetCache, parseHand, resolveRound, standardVariant } from "@perfect-draw/engine";
import { loadPrecomputedAnalysis, loadPrecomputedManifest } from "@perfect-draw/precomputed";
import type { Hand } from "@perfect-draw/engine";
import { getLibraryPayTable } from "@perfect-draw/paytables";
import { newId, trainingSchema } from "@perfect-draw/shared";
import { db, initializeDatabase } from "../src/data/db";
import { machineService } from "../src/services/machines";
import { walletService } from "../src/services/wallets";
import { sessionService } from "../src/services/sessions";
import { createPlayService } from "../src/services/play";
import { trainingService } from "../src/services/training";
import { lessonDue } from "../src/training/plans";
import { fixedPairs, graduated, mastered } from "../src/training/core";
import { statsService } from "../src/services/statistics";
import { paytableService } from "../src/services/paytables";
import { draftFromLibrary, quickFill } from "../src/paytables/model";
import type { DealTarget } from "../src/worker/engine-api";
import { StatsEngine } from "../src/worker/stats-engine";

const assets = fileURLToPath(new URL("../../../packages/precomputed/assets/", import.meta.url));
const fromDisk = (async (url: string) => new Response(await readFile(assets + url.split("/").pop()))) as unknown as typeof fetch;

const table = getLibraryPayTable("jacks-or-better-9-6");
let clock = new Date("2026-12-01T09:00:00").getTime();
/** The categories the (fake) engine says a table can deal: every card's by default. */
let onTable: string[] | null = null;
beforeEach(async () => {
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  onTable = null;
  vi.spyOn(trainingService, "catalogOn").mockImplementation(async () =>
    (onTable ?? (await trainingService.cards()).map(card => card.label)).map(label => ({ label, frequency: 0.01, meanGap: 0.5 })));
  // The (fake) worker's pair rule: a hand belongs to every pair whose right hold is its best hold. Runs replay history.
  vi.spyOn(trainingService, "pairStreaks").mockImplementation(async (id, coins, pairs, limit) => {
    const rows = (await db.records("decisions").toArray())
      .filter(row => row.paytableId === id && row.coins === coins && !row.isCorrection && (row.attemptIndex ?? 0) === 0)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    return pairs.map(pair => {
      let streak = 0;
      for (const row of rows) {
        if (bestOf(row.dealtCards, coins) !== pair.correct) continue;
        if (row.evLoss > 1e-9 || ++streak >= limit) break;
      }
      return streak;
    });
  });
  vi.spyOn(trainingService, "pairHits").mockImplementation(async (_id, coins, hand, targets) =>
    targets.flatMap((target, index) => target.bestLabel === bestOf(hand, coins) ? [index] : []));
  vi.spyOn(trainingService, "canonicalLabels").mockResolvedValue([]); // canonical ties: with the real engine below
  await db.transaction("rw", db.tables, async () => { for (const item of db.tables) await item.clear(); });
  await initializeDatabase();
});
afterEach(() => vi.restoreAllMocks());

/** A play service whose "worker" deals the given hand and records what each deal asked for. */
async function setup(hand = "Ah Kh Qh Jh 2c", on = table) {
  const cards = parseHand(hand);
  const api = {
    prepareRound: vi.fn(async (_id: string, coins: number) => ({
      analysis: analyzeHandFast(cards, standardVariant.valueVector(on, coins, {}), on.familyId),
      drawDecks: [Array.from({ length: 52 }, (_, i) => i).filter(card => !cards.includes(card))],
    })),
    resolveRound: vi.fn(),
  };
  const play = createPlayService(() => api as never);
  // The same, with the training plan's random choices fixed (0.3: not an ordinary hand; a card coming due before a rarely seen one).
  const fixedPlay = (random = 0.3) => createPlayService(() => api as never, { nextDeal: (session, coins) => trainingService.nextDeal(session, coins, () => random) });
  const wallet = await walletService.create({ name: "Practice", initialCents: 10_000 });
  const machine = await machineService.save({ name: "Jacks", paytableId: on.id, defaultWalletId: wallet.id, denominationCents: 25 });
  return { play, api, machine, fixedPlay };
}
const bestOf = (hand: readonly number[], coins: number) => analyzeHandFast([...hand] as unknown as Hand, standardVariant.valueVector(table, coins, {})).best.label;
const RF4 = analyzeHandFast(parseHand("Ah Kh Qh Jh 2c"), standardVariant.valueVector(table, 5, {})).best.label;
const card = (label: string, dueAt: number, evLostTotal = 0.1) => ({
  id: newId(), updatedAt: clock, deletedAt: null, familyId: "jacks_or_better", label, alpha: 8, beta: 2, lastSeenAt: clock - 86_400_000,
  fsrsStability: 3, fsrsDifficulty: 5, dueAt, evLostTotal, reps: 2, lapses: 0, lastReviewedAt: clock - 86_400_000,
});
const reviewOf = async (id: string) => (await sessionService.list()).find(row => row.id === id)!.training!.review!;
async function answer(play: ReturnType<typeof createPlayService>, sessionId: string, mask: number) {
  const dealt = await play.deal(sessionId, (await sessionService.list()).find(row => row.id === sessionId)!.state.handId);
  await sessionService.applyAction(sessionId, { type: "hold", heldMask: mask, handId: dealt.state.handId });
  return play.submit(sessionId, dealt.state.handId!);
}

describe("review cards from play", () => {
  it("every first decision updates its category's card; a mistake brings it back in 10 minutes", async () => {
    const { play, machine } = await setup();
    const drill = await sessionService.start({ machineId: machine.id, mode: "drill" });
    await answer(play, drill.id, 0b00000); // drawing five instead of holding the four to a royal: a mistake
    let [card] = await trainingService.cards();
    expect(card).toMatchObject({ familyId: "jacks_or_better", alpha: 1, beta: 2, reps: 1, dueAt: clock + 600_000 });
    expect(card.evLostTotal).toBeGreaterThan(0);
    clock += 60_000;
    await answer(play, drill.id, 0b01111); // right, but not due yet: counts only
    [card] = await trainingService.cards();
    expect([card.alpha, card.reps, card.dueAt]).toEqual([2, 1, clock - 60_000 + 600_000]);
  });
});

describe("today's review", () => {
  it("is a set number of hands: due cards first, then cards coming due; a miss comes back; then Another round", async () => {
    const { api, machine, fixedPlay } = await setup();
    const play = fixedPlay();
    await db.table("categoryMastery").bulkPut([card("cheap", clock - 3_600_000), card("costly", clock - 60_000, 2), card("soon", clock + 86_400_000)]);
    await trainingService.setReviewLength(10);
    const review = await trainingService.start({ machineId: machine.id, kind: "review" });
    expect(review.training?.review).toMatchObject({ length: 10, answered: 0, missed: [], dealt: [] });
    const targets = () => api.prepareRound.mock.calls.map(call => ((call as unknown[])[4] as { labels?: string[] }).labels?.[0] ?? "any");
    await answer(play, review.id, 0b01111);
    await answer(play, review.id, 0b01111);
    await answer(play, review.id, 0b01111);
    expect(targets()).toEqual(["costly", "cheap", "soon"]);
    expect(api.prepareRound).toHaveBeenNthCalledWith(1, table.id, 5, 1, null, { labels: ["costly"], strict: true });
    // A miss (the dealt hand's best hold is a four to a royal) comes back three hands later, by that hold.
    await answer(play, review.id, 0);
    expect(await reviewOf(review.id)).toMatchObject({ answered: 4, mistakes: 1, missed: [{ label: RF4, at: 4, tries: 1 }] });
    for (let index = 0; index < 4; index++) await answer(play, review.id, 0b01111);
    expect(targets()[7]).toBe(RF4);
    expect(await reviewOf(review.id)).toMatchObject({ dueReviewed: 2, missed: [] });
    // After its 10 hands the review is done, until another round.
    for (let index = 0; index < 2; index++) await answer(play, review.id, 0b01111);
    expect(await reviewOf(review.id)).toMatchObject({ answered: 10, pending: null });
    await expect(play.deal(review.id, (await sessionService.list()).find(row => row.id === review.id)!.state.handId)).rejects.toThrow("this review's 10 hands");
    await trainingService.anotherRound(review.id);
    expect((await reviewOf(review.id)).length).toBe(20);
    await answer(play, review.id, 0b01111);
    expect((await reviewOf(review.id)).answered).toBe(11);
  });
  it("starts a review state for a review session made before reviews had a length", async () => {
    const { machine, fixedPlay } = await setup();
    await db.table("categoryMastery").put(card("cheap", clock - 3_600_000));
    const old = await sessionService.start({ machineId: machine.id, mode: "drill", training: { kind: "review", keepGoing: false } });
    expect(old.training?.review).toBeUndefined();
    await answer(fixedPlay(), old.id, 0b01111);
    expect(await reviewOf(old.id)).toMatchObject({ length: 50, answered: 1, dealt: ["cheap"], dueReviewed: 1 });
  });
  it("only reviews cards the table can deal: a family-wide card from another pay table is never served there", async () => {
    await setup();
    const nsud = getLibraryPayTable("deuces-wild-nsud"), fullPay = getLibraryPayTable("deuces-wild-full-pay");
    const wallet = await walletService.create({ name: "Deuces", initialCents: 10_000 });
    const onNsud = await machineService.save({ name: "NSUD", paytableId: nsud.id, defaultWalletId: wallet.id, denominationCents: 25 });
    const onFullPay = await machineService.save({ name: "Full Pay", paytableId: fullPay.id, defaultWalletId: wallet.id, denominationCents: 25 });
    // An overdue card for a category that is a best hold on NSUD but never on Full-Pay Deuces Wild (see training-tables.test).
    await db.table("categoryMastery").put({ ...card("D0_2P", clock - 3_600_000, 0.4), familyId: "deuces_wild" });
    vi.mocked(trainingService.catalogOn).mockImplementation(async id =>
      (id === nsud.id ? ["D0_2P", "D0_HP"] : ["D0_HP"]).map(label => ({ label, frequency: 0.01, meanGap: 0.5 })));
    const there = await trainingService.start({ machineId: onNsud.id, kind: "review" });
    expect((await trainingService.nextDeal(there, 5, () => 0.3)).target).toEqual({ labels: ["D0_2P"], strict: true });
    const here = await trainingService.start({ machineId: onFullPay.id, kind: "review" });
    expect(await trainingService.queue(await trainingService.table(fullPay.id, 5))).toMatchObject({ due: [], rarelySeen: 1 });
    // Its hands are holds this table deals (here, one never had), or ordinary deals: never the other table's card.
    expect(await trainingService.nextDeal(here, 5, () => 0.3)).toMatchObject({ target: { labels: ["D0_HP"], strict: true }, review: { pick: { reason: "rare" } } });
    expect(await trainingService.nextDeal(here, 5, () => 0.1)).toMatchObject({ target: {}, review: { pick: { reason: "ordinary" } } });
  });
});

describe("quiet feedback", () => {
  it("keeps an open quiet session's answers off Train: its cards, review and weakness targets, even for an existing card", async () => {
    const { play, api, machine } = await setup();
    api.resolveRound.mockImplementation(async (hand: Hand, mask: number, decks: number[][], _id: string, coins: number) =>
      resolveRound(hand, mask, decks, table.familyId, standardVariant.valueVector(table, coins, {})));
    // An existing card: answered right in Rapid Drill (always graded, never quiet).
    const drill = await sessionService.start({ machineId: machine.id, mode: "drill", feedbackMode: "silent_report" });
    await answer(play, drill.id, 0b01111);
    const [answered] = await trainingService.cards();
    const scope = () => trainingService.table(table.id, 5);
    expect((await trainingService.queue(await scope())).hidden.size).toBe(0);
    // The same category held wrong in a quiet Free Play session that stays open.
    const quiet = await sessionService.start({ machineId: machine.id, mode: "free_play", feedbackMode: "silent_report" });
    await answer(play, quiet.id, 0);
    clock += 11 * 60_000; // the lapse is due again: review must not show it either
    vi.spyOn(statsService, "report").mockResolvedValue({ confusion: [{ bestLabel: answered.label, chosenLabel: "DRAW5", weightedEvLost: 1 }] } as never);
    expect([...(await trainingService.queue(await scope())).hidden]).toEqual([answered.label]);
    expect((await trainingService.queue(await scope())).due).toEqual([]);
    expect(await trainingService.weaknessTargets(table.id, 5)).toEqual([]);
    await sessionService.close(quiet.id);
    expect((await trainingService.queue(await scope())).due.map(item => item.label)).toEqual([answered.label]);
    expect(await trainingService.weaknessTargets(table.id, 5)).toEqual([{ bestLabel: answered.label, chosenLabel: "DRAW5", weight: 1, streak: 0 }]);
  });
});

describe("training plans", () => {
  it("close calls ask for hands within the slider's gap (credits per coin × the bet)", async () => {
    const { play, api, machine } = await setup();
    const session = await trainingService.start({ machineId: machine.id, kind: "close_calls", closeCallPerCoin: 0.25 });
    expect(session.training).toMatchObject({ kind: "close_calls", closeCallPerCoin: 0.25 });
    await play.deal(session.id, null);
    expect(api.prepareRound).toHaveBeenLastCalledWith(table.id, 5, 1, null, { closeCallMaxGap: 1.25 });
  });
  it("the Weakness Trainer mixes its targets, due cards and real hands", async () => {
    const { machine } = await setup();
    vi.spyOn(trainingService, "weaknessTargets").mockResolvedValue([{ bestLabel: "Two pair", chosenLabel: "One pair", weight: 1, streak: 0 }]);
    const session = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    expect(session.training).toMatchObject({ targets: [{ bestLabel: "Two pair", chosenLabel: "One pair", weight: 1, streak: 0 }], targetsAt: 0 });
    expect(await trainingService.nextDeal(session, 5, () => 0.1)).toEqual({ target: { labels: ["Two pair"], pairs: [{ correct: "Two pair", confusedWith: "One pair" }] }, weakness: { target: 0, targets: [{ bestLabel: "Two pair", chosenLabel: "One pair", weight: 1, streak: 0 }], fixed: [], refreshedAt: undefined } });
    expect(await trainingService.nextDeal(session, 5, () => 0.95)).toEqual({ target: { labels: undefined, pairs: undefined }, weakness: { target: null, targets: [{ bestLabel: "Two pair", chosenLabel: "One pair", weight: 1, streak: 0 }], fixed: [], refreshedAt: undefined } });
    // A due card gets 10% of hands.
    await db.table("categoryMastery").put(card("Due one", clock - 60_000));
    expect((await trainingService.nextDeal(session, 5, () => 0.75)).target).toEqual({ labels: ["Due one"], pairs: undefined });
  });
  it("the Weakness Trainer drops a pair after 10 of its hands right in a row, and re-reads its targets every 25 hands", async () => {
    const { machine, fixedPlay } = await setup();
    const play = fixedPlay(0.1); // always a target's hand
    const reads = vi.spyOn(trainingService, "weaknessTargets")
      .mockResolvedValueOnce([{ bestLabel: RF4, chosenLabel: "DRAW5", weight: 2, streak: 7 }, { bestLabel: "Two pair", chosenLabel: "One pair", weight: 0, streak: 0 }])
      .mockResolvedValue([{ bestLabel: "Two pair", chosenLabel: "One pair", weight: 1, streak: 0 }]);
    const session = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    const training = async () => (await sessionService.list()).find(row => row.id === session.id)!.training!;
    await answer(play, session.id, 0); // a mistake resets the run
    expect((await training()).targets![0].streak).toBe(0);
    for (let index = 0; index < 9; index++) await answer(play, session.id, 0b01111);
    expect((await training()).targets![0]).toMatchObject({ bestLabel: RF4, streak: 9 });
    await answer(play, session.id, 0b01111);
    expect(await training()).toMatchObject({ targets: [{ bestLabel: "Two pair" }], fixed: [{ bestLabel: RF4, chosenLabel: "DRAW5", streak: 10 }], pendingTarget: null, pendingPairs: [] });
    expect(reads).toHaveBeenCalledTimes(1);
    // Hand 26 is dealt from a fresh read.
    for (let index = 0; index < 15; index++) await answer(play, session.id, 0b01111);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(await training()).toMatchObject({ targetsAt: 25, targets: [{ bestLabel: "Two pair", weight: 1 }] });
  });
  it("lists a pair once when it comes back after a mistake and is fixed again (PR #25 review)", async () => {
    const { machine, fixedPlay } = await setup();
    const play = fixedPlay(0.1);
    const pair = { bestLabel: RF4, chosenLabel: "DRAW5", weight: 2 };
    // Fixed at hand 10; the re-read at hand 26 has it back (history: the miss at hand 25).
    vi.spyOn(trainingService, "weaknessTargets").mockResolvedValue([{ ...pair, streak: 0 }]);
    const session = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    const training = async () => (await sessionService.list()).find(row => row.id === session.id)!.training!;
    for (let index = 0; index < 10; index++) await answer(play, session.id, 0b01111);
    expect(await training()).toMatchObject({ targets: [], fixed: [{ bestLabel: RF4, chosenLabel: "DRAW5" }] });
    for (let index = 0; index < 14; index++) await answer(play, session.id, 0b01111);
    await answer(play, session.id, 0); // hand 25: a miss
    await answer(play, session.id, 0b01111); // hand 26, from the re-read: the pair is back
    expect(await training()).toMatchObject({ targetsAt: 25, targets: [{ bestLabel: RF4, streak: 1 }] });
    expect(fixedPairs(await training())).toEqual([]);
    for (let index = 0; index < 9; index++) await answer(play, session.id, 0b01111);
    const after = await training();
    expect(after.targets).toEqual([]);
    expect(after.fixed).toHaveLength(1);
    expect(after.fixed![0]).toMatchObject({ bestLabel: RF4, chosenLabel: "DRAW5", streak: 10 });
  });
  it("counts every hand of a pair toward its run, however it was dealt (PR #18 review)", async () => {
    const { machine, fixedPlay } = await setup();
    const targeted = fixedPlay(0.1), ordinary = fixedPlay(0.95);
    vi.spyOn(trainingService, "weaknessTargets").mockResolvedValue([{ bestLabel: RF4, chosenLabel: "DRAW5", weight: 2, streak: 0 }]);
    const session = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    const training = async () => (await sessionService.list()).find(row => row.id === session.id)!.training!;
    for (let index = 0; index < 9; index++) await answer(targeted, session.id, 0b01111);
    expect((await training()).targets![0].streak).toBe(9);
    // A hand of the pair dealt as an ordinary hand (not for the target): its mistake still ends the run...
    const dealt = await ordinary.deal(session.id, (await sessionService.list()).find(row => row.id === session.id)!.state.handId);
    expect(dealt.training).toMatchObject({ pendingTarget: null, pendingPairs: [0] });
    await sessionService.applyAction(session.id, { type: "hold", heldMask: 0, handId: dealt.state.handId });
    await ordinary.submit(session.id, dealt.state.handId!);
    expect((await training()).targets![0].streak).toBe(0);
    // ...so the next targeted right answer is 1 in a row, not "fixed"; and an ordinary right answer counts too.
    await answer(targeted, session.id, 0b01111);
    await answer(ordinary, session.id, 0b01111);
    expect(await training()).toMatchObject({ targets: [{ bestLabel: RF4, streak: 2 }] });
    expect((await training()).fixed ?? []).toEqual([]);
  });
  it("a hand that isn't one of a pair's leaves its run alone, even when dealt for it", async () => {
    const { machine, fixedPlay } = await setup();
    vi.spyOn(trainingService, "weaknessTargets").mockResolvedValue([{ bestLabel: "Two pair", chosenLabel: "One pair", weight: 1, streak: 4 }]);
    vi.mocked(trainingService.pairStreaks).mockResolvedValue([4]); // as history has it
    const session = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    await answer(fixedPlay(0.1), session.id, 0); // the fake worker dealt RF4, not a two pair
    expect((await sessionService.list()).find(row => row.id === session.id)!.training).toMatchObject({ targets: [{ streak: 4 }], pendingPairs: [] });
  });
  it("keeps reading past fixed pairs until it has five unfixed ones (PR #18 review)", async () => {
    await setup();
    const confusion = Array.from({ length: 40 }, (_, i) => ({ bestLabel: `B${i}`, chosenLabel: `c${i}`, weightedEvLost: 100 - i }));
    vi.spyOn(statsService, "report").mockResolvedValue({ confusion } as never);
    // The costliest 15 are fixed; 16th, 18th, 20th, 22nd and 24th are not.
    const fixed = (label: string) => Number(label.slice(1)) < 15 || Number(label.slice(1)) % 2 === 0;
    vi.mocked(trainingService.pairStreaks).mockImplementation(async (_id, _coins, pairs) => pairs.map(pair => fixed(pair.correct) ? 10 : 3));
    expect((await trainingService.weaknessTargets(table.id, 5)).map(target => target.bestLabel)).toEqual(["B15", "B17", "B19", "B21", "B23"]);
    expect(trainingService.pairStreaks).toHaveBeenCalledTimes(2); // in batches of 15, stopping once it has five
    vi.mocked(trainingService.pairStreaks).mockImplementation(async (_id, _coins, pairs) => pairs.map(pair => pair.correct === "B39" ? 0 : 10));
    expect((await trainingService.weaknessTargets(table.id, 5)).map(target => target.bestLabel)).toEqual(["B39"]);
  });
  it("leave out pairs you've fixed: 10 of their hands right in a row", async () => {
    await setup();
    vi.spyOn(statsService, "report").mockResolvedValue({ confusion: [
      { bestLabel: "A", chosenLabel: "a", weightedEvLost: 3 }, { bestLabel: "B", chosenLabel: "b", weightedEvLost: 2 },
    ] } as never);
    vi.mocked(trainingService.pairStreaks).mockResolvedValue([10, 4]);
    expect(await trainingService.weaknessTargets(table.id, 5)).toEqual([{ bestLabel: "B", chosenLabel: "b", weight: 2, streak: 4 }]);
    expect(trainingService.pairStreaks).toHaveBeenCalledWith(table.id, 5, [{ correct: "A", confusedWith: "a" }, { correct: "B", confusedWith: "b" }], 10);
  });
  it("only run in Rapid Drill, and a review's length stays in range", async () => {
    const { machine } = await setup();
    await expect(sessionService.start({ machineId: machine.id, mode: "free_play", training: { kind: "review", keepGoing: false } })).rejects.toThrow("Rapid Drill");
    await expect(trainingService.setReviewLength(5)).rejects.toThrow();
    await expect(trainingService.setReviewLength(201)).rejects.toThrow();
  });
});

describe("round B", () => {
  it("the Strategy Ladder deals its lines at 5 coins, climbs on first answers, and carries on in the next session", async () => {
    const { play, api } = await setup();
    const wallet = await walletService.create({ name: "Ladder", initialCents: 10_000 });
    const machine = await machineService.save({ name: "One coin", paytableId: table.id, coins: 1, defaultWalletId: wallet.id, denominationCents: 25 });
    vi.spyOn(trainingService, "ladderChart").mockResolvedValue({
      familyId: "jacks_or_better", tier: "Expert", returnPct: 99.5, optimalReturnPct: 99.54, coins: 5,
      lines: [{ label: "RF4", freq: 0.01, dealable: true, values: [null] }, { label: "rare", freq: 0, dealable: false, values: [null] }, { label: "2P", freq: 0.02, dealable: true, values: [null] }], tieBreakRule: "Fewest penalty cards.",
    });
    const ladder = await trainingService.start({ machineId: machine.id, kind: "ladder", tier: "Expert" });
    expect(ladder.training?.ladder).toEqual({ tier: "Expert", lines: [0, 2], step: 1, streak: 0, pending: null, answered: null, taught: 0, fresh: 0, progressAt: clock });
    // Max bet whatever the machine's default; the table can't change it.
    await expect(sessionService.applyAction(ladder.id, { type: "bet", coins: 2 })).rejects.toThrow("5 coins");
    for (let hand = 0; hand < 4; hand++) {
      await answer(play, ladder.id, 0b01111);
      expect(api.prepareRound).toHaveBeenLastCalledWith(table.id, 5, 1, null, { ladder: { tier: "Expert", line: 0 } });
    }
    let session = (await sessionService.list()).find(row => row.id === ladder.id)!;
    expect(session.training?.ladder).toMatchObject({ step: 2, streak: 0, pending: null });
    // A wrong answer on the newest line resets its run.
    vi.spyOn(Math, "random").mockReturnValue(0.1); // newest line
    await answer(play, ladder.id, 0);
    session = (await sessionService.list()).find(row => row.id === ladder.id)!;
    expect(api.prepareRound).toHaveBeenLastCalledWith(table.id, 5, 1, null, { ladder: { tier: "Expert", line: 2 } });
    expect(session.training?.ladder).toMatchObject({ step: 2, streak: 0 });
    await answer(play, ladder.id, 0b01111);
    await sessionService.close(ladder.id);
    // The next ladder on this chart carries on; starting over goes back to line 1; another chart starts fresh.
    clock += 1000;
    const resumed = await trainingService.start({ machineId: machine.id, kind: "ladder", tier: "Expert" });
    expect(resumed.training?.ladder).toMatchObject({ step: 2, streak: 1 });
    clock += 1000;
    expect((await trainingService.start({ machineId: machine.id, kind: "ladder", tier: "Expert", restart: true })).training?.ladder).toMatchObject({ step: 1, streak: 0 });
    // Closing the older ladder afterwards changes only its session, not which progress is newest (PR #10 review).
    clock += 1000;
    await sessionService.close(resumed.id);
    expect(await trainingService.ladderProgress(table.id, "Expert")).toMatchObject({ step: 1, streak: 0 });
    expect((await trainingService.start({ machineId: machine.id, kind: "ladder", tier: "Expert" })).training?.ladder).toMatchObject({ step: 1 });
    expect((await trainingService.start({ machineId: machine.id, kind: "ladder", tier: "Beginner" })).training?.ladder).toMatchObject({ tier: "Beginner", step: 1 });
  });
  it("a ladder's lesson is read once: only that is saved, and it carries on in the next session; starting over teaches again", async () => {
    const { play, machine } = await setup();
    vi.spyOn(trainingService, "ladderChart").mockResolvedValue({
      familyId: "jacks_or_better", tier: "Beginner", returnPct: 99.5, optimalReturnPct: 99.54, coins: 5,
      lines: [{ label: "RF4", freq: 0.01, dealable: true, values: [null] }, { label: "2P", freq: 0.02, dealable: true, values: [null] }], tieBreakRule: "Fewest penalty cards.",
    });
    const stored = async (id: string) => (await sessionService.list()).find(row => row.id === id)!;
    const start = (restart = false) => trainingService.start({ machineId: machine.id, kind: "ladder", tier: "Beginner", restart });
    const first = await start();
    expect(lessonDue(first.training!.ladder!)).toBe(0);
    clock += 1000;
    await trainingService.lessonRead(first.id, 1);
    // Not a hand: no decision, card, wallet or progress changes, only that the lesson was read and its line comes next.
    let session = await stored(first.id);
    expect(session).toEqual({ ...first, updatedAt: clock, training: { ...first.training, ladder: { ...first.training!.ladder!, taught: 1, fresh: 2 } } });
    expect(await db.records("decisions").count()).toBe(0);
    expect(await db.records("categoryMastery").count()).toBe(0);
    // A second tap changes nothing, nor does one for another step.
    clock += 1000;
    await trainingService.lessonRead(first.id, 1); await trainingService.lessonRead(first.id, 2);
    expect(await stored(first.id)).toEqual(session);
    // The hand in play hides its line in `answered` until its first answer.
    session = await play.deal(first.id, session.state.handId);
    expect(session.training!.ladder).toMatchObject({ pending: 0, answered: null });
    session = await play.submit(first.id, session.state.handId!);
    expect(session.training!.ladder).toMatchObject({ pending: null, answered: { line: 0, isNew: true }, fresh: 1 });
    // Reading it again makes the next hands its line's again, and changes nothing else.
    const answered = session;
    session = await trainingService.lessonRead(first.id, 1);
    expect(session).toEqual({ ...answered, updatedAt: clock, training: { ...answered.training, ladder: { ...answered.training!.ladder!, fresh: 2 } } });
    // Read stays read in the next session, which hasn't answered a hand yet.
    await sessionService.close(first.id);
    clock += 1000;
    const resumed = await start();
    expect(resumed.training!.ladder).toMatchObject({ step: 1, taught: 1, fresh: 2, answered: null });
    expect(lessonDue(resumed.training!.ladder!)).toBeNull();
    clock += 1000;
    const over = await start(true);
    expect(lessonDue(over.training!.ladder!)).toBe(0);
    // Reading an older ladder's lesson doesn't make it the latest again.
    await trainingService.lessonRead(resumed.id, 1);
    expect((await trainingService.ladderProgress(table.id, "Beginner"))!.sessionId).toBe(over.id);
    await expect(trainingService.lessonRead((await trainingService.start({ machineId: machine.id, kind: "close_calls" })).id, 1)).rejects.toThrow("Only a Strategy Ladder");
  });
  it("a ladder saved before lessons still loads, with no lesson read and no answered line", () => {
    const old = { kind: "ladder", ladder: { tier: "Expert", lines: [0, 2], step: 2, streak: 3, pending: 2, progressAt: 5 } };
    const ladder = trainingSchema.parse(old).ladder!;
    expect(ladder).toEqual({ ...old.ladder, taught: 0, fresh: 0, answered: null });
    expect(lessonDue(ladder)).toBeNull(); // in the middle of its line
  });
  it("the Pay Table Switcher deals one hand on each table in turn, and records each answer on its own table", async () => {
    const { play, api, machine } = await setup();
    const other = getLibraryPayTable("jacks-or-better-8-5");
    await expect(trainingService.start({ machineId: machine.id, kind: "switcher", compareWith: [getLibraryPayTable("deuces-wild-nsud").id] })).rejects.toThrow("same game");
    await expect(trainingService.start({ machineId: machine.id, kind: "switcher", compareWith: [] })).rejects.toThrow("one or two");
    const session = await trainingService.start({ machineId: machine.id, kind: "switcher", compareWith: [other.id] });
    expect(session.training?.switcher).toEqual({ tables: [table.id, other.id], round: null });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await answer(play, session.id, 0b01111);
    expect(api.prepareRound).toHaveBeenLastCalledWith(table.id, 5, 1, null, { paytableId: table.id, switcher: { others: [other.id], differ: true } });
    let state = (await sessionService.list()).find(row => row.id === session.id)!;
    expect(state.state.handPaytableId).toBeNull();
    const hand = state.state.analysis!.hand;
    expect(state.training?.switcher?.round).toEqual({ hand, next: 1 });
    await answer(play, session.id, 0b01111);
    expect(api.prepareRound).toHaveBeenLastCalledWith(other.id, 5, 1, null, { paytableId: other.id, hand });
    state = (await sessionService.list()).find(row => row.id === session.id)!;
    expect(state.state.handPaytableId).toBe(other.id);
    expect(state.training?.switcher?.round).toEqual({ hand, next: 2 });
    const decisions = (await db.table("decisions").toArray()).filter(row => row.sessionId === session.id).sort((x, y) => x.createdAt - y.createdAt);
    expect(decisions.map(row => row.paytableId)).toEqual([table.id, other.id]);
    // Every table at the machine's bet: the bet can't change mid-round (PR #10 review).
    expect(decisions.map(row => row.coins)).toEqual([5, 5]);
    await expect(sessionService.applyAction(session.id, { type: "bet", coins: 1 })).rejects.toThrow("the machine's bet");
    // The round is done: the next deal starts a new one on the machine's table.
    await answer(play, session.id, 0b01111);
    expect(api.prepareRound).toHaveBeenLastCalledWith(table.id, 5, 1, null, { paytableId: table.id, switcher: { others: [other.id], differ: true } });
  });
  it("an open Switcher keeps its comparison tables: they can't be deleted until it closes", async () => {
    const { machine } = await setup();
    const quick = quickFill(draftFromLibrary("jacks_or_better"), "7/5");
    if ("error" in quick) throw new Error(quick.error);
    const custom = await paytableService.saveCustom({ name: "7/5 Jacks", draft: quick.draft });
    const session = await trainingService.start({ machineId: machine.id, kind: "switcher", compareWith: [custom.id] });
    await expect(paytableService.remove(custom.id)).rejects.toThrow("An open session uses this pay table");
    await sessionService.pause(session.id); // a paused session still counts
    await expect(paytableService.remove(custom.id)).rejects.toThrow("An open session uses this pay table");
    await sessionService.close(session.id);
    await paytableService.remove(custom.id);
    expect(await paytableService.listCustom()).toEqual([]);
  });
});

/*
 * PR #18 review: a paused Weakness Trainer's saved runs must follow history, which counts first answers from every
 * session. With the real 9/6 Jacks analysis behind the pair rule (pairStreaks and pairHits), only the deal is fixed.
 */
describe("the Weakness Trainer across sessions", () => {
  let stats: StatsEngine;
  beforeAll(async () => {
    const manifest = await loadPrecomputedManifest({ fetch: fromDisk });
    stats = new StatsEngine(id => loadPrecomputedAnalysis(id, manifest, { fetch: fromDisk }));
  }, 60_000);
  async function realPairs() {
    vi.mocked(trainingService.pairStreaks).mockImplementation((id, coins, pairs, limit) => stats.pairStreaks(id, coins, pairs, limit));
    vi.mocked(trainingService.pairHits).mockImplementation(async (id, coins, hand, targets) =>
      (await stats.pairHits(id, coins, canonicalizeHand([...hand] as unknown as Hand).id, targets.map(target => ({ correct: target.bestLabel, confusedWith: target.chosenLabel }))))
        .flatMap((hit, index) => hit ? [index] : []));
    const { analysis } = await stats.game(table.id, 5);
    const row = analysis.perHand.get(canonicalizeHand(parseHand("Ah Kh Qh Jh 2c")).id)!;
    return { bestLabel: row.bestLabel, chosenLabel: row.secondLabel, weight: 1, streak: 0 };
  }
  for (const phase of ["between hands", "with a hand already dealt"] as const) it(`a miss in another session ends a paused trainer's run (paused ${phase})`, async () => {
    const { machine, play, fixedPlay } = await setup();
    const target = await realPairs();
    const pair = { correct: target.bestLabel, confusedWith: target.chosenLabel };
    vi.spyOn(trainingService, "weaknessTargets").mockResolvedValue([target]);
    const tick = () => { clock += 1000; };
    const a = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    const trainer = fixedPlay(0.1);
    const training = async () => (await sessionService.list()).find(row => row.id === a.id)!.training!;
    tick(); await answer(trainer, a.id, 0);
    for (let index = 0; index < 9; index++) { tick(); await answer(trainer, a.id, 0b01111); }
    expect((await training()).targets![0].streak).toBe(9);
    expect(await stats.pairStreaks(table.id, 5, [pair], 10)).toEqual([9]);
    // Session A pauses (after dealing its next hand, in the second case); drill B misses a hand of the pair and closes.
    const pending = phase === "between hands" ? null : await trainer.deal(a.id, (await sessionService.list()).find(row => row.id === a.id)!.state.handId);
    await sessionService.pause(a.id);
    const b = await sessionService.start({ machineId: machine.id, mode: "drill" });
    tick(); await answer(play, b.id, 0);
    await sessionService.close(b.id);
    expect(await stats.pairStreaks(table.id, 5, [pair], 10)).toEqual([0]);
    // A resumes and answers one hand of the pair right: a run of 1, as history has it, not "fixed".
    await sessionService.resume(a.id);
    tick();
    if (pending) {
      await sessionService.applyAction(a.id, { type: "hold", heldMask: 0b01111, handId: pending.state.handId });
      await trainer.submit(a.id, pending.state.handId!);
    } else await answer(trainer, a.id, 0b01111);
    expect(await stats.pairStreaks(table.id, 5, [pair], 10)).toEqual([1]);
    expect(await training()).toMatchObject({ targets: [{ bestLabel: target.bestLabel, streak: 1 }] });
    expect((await training()).fixed ?? []).toEqual([]);
    // And the live run keeps agreeing: nine more right fix the pair at the same answer history does.
    for (let index = 0; index < 8; index++) { tick(); await answer(trainer, a.id, 0b01111); }
    expect((await training()).targets![0].streak).toBe(9);
    tick(); await answer(trainer, a.id, 0b01111);
    expect(await stats.pairStreaks(table.id, 5, [pair], 10)).toEqual([10]);
    expect(await training()).toMatchObject({ targets: [], fixed: [{ bestLabel: target.bestLabel, streak: 10 }] });
  }, 60_000);
  it("a pair fixed in another session leaves a paused trainer's targets on its next deal", async () => {
    const { machine, play, fixedPlay } = await setup();
    const target = await realPairs();
    vi.spyOn(trainingService, "weaknessTargets").mockResolvedValue([target, { bestLabel: "2P", chosenLabel: "LP", weight: 1, streak: 0 }]);
    const a = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    await sessionService.pause(a.id);
    const b = await sessionService.start({ machineId: machine.id, mode: "drill" });
    for (let index = 0; index < 10; index++) { clock += 1000; await answer(play, b.id, 0b01111); }
    await sessionService.close(b.id);
    await sessionService.resume(a.id);
    clock += 1000; await answer(fixedPlay(0.95), a.id, 0b01111);
    expect((await sessionService.list()).find(row => row.id === a.id)!.training).toMatchObject({
      targets: [{ bestLabel: "2P" }], fixed: [{ bestLabel: target.bestLabel, streak: 10 }],
    });
  }, 60_000);
  it("a habit you haven't changed is never fixed, and one you have is fixed after ten of its hands", async () => {
    const { api, machine } = await setup();
    await realPairs();
    let solver = "";
    const engine = new StatsEngine(async id => (await stats.game(id, 5)).analysis, family => { if (family !== solver) clearSubsetCache(); solver = family; });
    api.prepareRound.mockImplementation((async (id: string, coins: number, _lines: number, _focus: unknown, target: DealTarget) => {
      const analysis = await engine.prepareDeal(id, coins, target);
      return { analysis, drawDecks: [Array.from({ length: 52 }, (_, i) => i).filter(card => !analysis.hand.includes(card))] };
    }) as never);
    const pair = { bestLabel: "LP", chosenLabel: "4ST_inside_h0", weight: 1, streak: 0 };
    vi.spyOn(trainingService, "weaknessTargets").mockImplementation(async (id, coins) => {
      const [streak] = await stats.pairStreaks(id, coins, [{ correct: pair.bestLabel, confusedWith: pair.chosenLabel }], 10);
      return streak !== null && streak < 10 ? [{ ...pair, streak }] : [];
    });
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    vi.spyOn(Math, "random").mockImplementation(random);
    const play = createPlayService(() => api as never);
    const session = await trainingService.start({ machineId: machine.id, kind: "weakness" });
    const training = async () => (await sessionService.list()).find(row => row.id === session.id)!.training!;
    /** Plays perfectly, but for drawing to an inside straight over a low pair until `learned`. Returns whether it had the choice. */
    const hand = async (learned: boolean) => {
      clock += 1000;
      const { state } = await play.deal(session.id, (await sessionService.list()).find(row => row.id === session.id)!.state.handId);
      const { best, results } = state.analysis!;
      const wrong = best.label === "LP" ? results.find(row => row.label.startsWith("4ST_inside")) : undefined;
      await sessionService.applyAction(session.id, { type: "hold", heldMask: (!learned && wrong || best).mask, handId: state.handId! });
      await play.submit(session.id, state.handId!);
      return !!wrong;
    };
    let tempted = 0;
    for (let index = 0; index < 60; index++) if (await hand(false)) tempted++;
    expect(tempted).toBeGreaterThan(30);
    expect(await training()).toMatchObject({ targets: [{ bestLabel: "LP", streak: 0 }] });
    expect((await training()).fixed ?? []).toEqual([]);
    let hands = 0;
    while (!(await training()).fixed?.length && hands < 60) { await hand(true); hands++; }
    expect(await training()).toMatchObject({ targets: [], fixed: [{ bestLabel: "LP", chosenLabel: "4ST_inside_h0", streak: 10 }] });
    expect(hands).toBeGreaterThanOrEqual(10);
    expect(hands).toBeLessThan(30);
  }, 120_000);
});

/*
 * "Mastered" is a whole hand type's rate, so a mistake made every time its rare situation comes up used to hide behind
 * the easy hands, and leave the Weakness Trainer. With the real 9/6 Jacks analysis and Statistics.
 */
describe("Mastered and open mistakes", () => {
  let stats: StatsEngine;
  beforeAll(async () => {
    const manifest = await loadPrecomputedManifest({ fetch: fromDisk });
    stats = new StatsEngine(id => loadPrecomputedAnalysis(id, manifest, { fetch: fromDisk }));
  }, 60_000);
  const id = (cards: string) => canonicalizeHand(parseHand(cards)).id;
  // Low pairs with and without an inside straight to draw to; the habit is drawing to it.
  const tempting = id("5c 5d 6h 7s 9c"), plain = id("5c 5d 8h Ts Kc");
  const pair = { bestLabel: "LP", chosenLabel: "4ST_inside_h0" };
  async function realEngine() {
    vi.mocked(trainingService.pairStreaks).mockImplementation((...args) => stats.pairStreaks(...args));
    vi.mocked(trainingService.canonicalLabels).mockImplementation((...args) => stats.canonicalLabels(...args));
    vi.spyOn(statsService, "report").mockImplementation(query => stats.report(query));
    const { machine } = await setup();
    const { key, analysis } = await stats.game(table.id, 5);
    const session = await sessionService.start({ machineId: machine.id, mode: "drill" });
    /** Answers: a decision and its card, as play records them. */
    const answers = async (hand: number, count: number, chosen?: string, on: { sessionId: string; coins?: number } = { sessionId: session.id }) => {
      const label = analysis.perHand.get(hand)!.bestLabel, cards = await trainingService.cards(), now = clock;
      const rows = Array.from({ length: count }, () => ({
        id: newId(), updatedAt: clock, deletedAt: null, createdAt: clock++, sessionId: on.sessionId, paytableId: table.id, coins: on.coins ?? 5, variantKind: "standard", variantConfig: {},
        analysisKey: key, canonicalHandId: hand, handId: newId(), handIndexInSession: 1, attemptIndex: 0, isCorrection: false, denominationCents: 25, dealtCards: parseHand("5c 5d 6h 7s 9c"),
        bestMask: 3, chosenMask: chosen ? 15 : 3, bestEv: 4, chosenEv: chosen ? 3 : 4, gapToSecond: 1, msSinceSessionStart: 1000, priorOutcome: "none", evLoss: chosen ? 1 : 0, bestLabel: label, chosenLabel: chosen ?? label,
        decisionMs: 1000, wasAutoHold: false, lines: 1,
      }));
      await db.table("decisions").bulkPut(rows);
      const old = cards.find(row => row.label === label) ?? { ...card(label, now + 9e9), alpha: 1, beta: 1, evLostTotal: 0 };
      await db.table("categoryMastery").put({ ...old, updatedAt: clock, alpha: old.alpha + (chosen ? 0 : count), beta: old.beta + (chosen ? count : 0) });
    };
    const lowPair = async () => (await trainingService.cards()).find(row => row.label === "LP")!;
    const badge = async () => mastered(await lowPair(), (await trainingService.mistakes(table.id, 5)).open);
    return { machine, answers, lowPair, badge };
  }
  it("a situation missed 7 times out of 7 stays a target and isn't Mastered, until ten of its hands in a row are right", async () => {
    const { answers, lowPair, badge } = await realEngine();
    await answers(plain, 500);
    expect(await badge()).toBe(true);
    await answers(tempting, 7, pair.chosenLabel);
    await answers(plain, 20);
    expect(graduated(await lowPair())).toBe(true); // 7 mistakes in 527 low pairs: 1.5%
    expect(await trainingService.weaknessTargets(table.id, 5)).toMatchObject([{ ...pair, streak: 0 }]);
    expect(await badge()).toBe(false);
    await answers(tempting, 9);
    expect(await trainingService.weaknessTargets(table.id, 5)).toMatchObject([{ ...pair, streak: 9 }]);
    expect(await badge()).toBe(false);
    await answers(tempting, 1);
    expect(await trainingService.weaknessTargets(table.id, 5)).toEqual([]);
    expect(await badge()).toBe(true);
  }, 60_000);
  it("a tied hand's mistakes hold back the type its answers were saved under, not only the one Statistics files them under", async () => {
    // Both pairs are held at a cost, and either pair is best: play saves the first by position, Statistics always the low one.
    const deuces = getLibraryPayTable("deuces-wild-full-pay"), dealt = "Jc Jd 5h 5s 9c";
    await realEngine();
    const { play, api, machine } = await setup(dealt, deuces);
    const vector = standardVariant.valueVector(deuces, 5, {});
    api.resolveRound.mockImplementation(async (hand: Hand, mask: number, decks: number[][]) => resolveRound(hand, mask, decks, deuces.familyId, vector));
    expect(analyzeHandFast(parseHand(dealt), vector, deuces.familyId).best.label).toBe("D0_HP");
    const pair = { bestLabel: "D0_LP", chosenLabel: "D0_2P" };
    await db.table("categoryMastery").bulkPut(["D0_HP", "D0_LP", "D0_3K"].map(label => ({ ...card(label, clock + 9e9), familyId: deuces.familyId, alpha: 501, beta: 1 })));
    const badges = async () => {
      const { open } = await trainingService.mistakes(deuces.id, 5);
      return (await trainingService.cards()).filter(row => mastered(row, open)).map(row => row.label).sort();
    };
    const drill = await sessionService.start({ machineId: machine.id, mode: "drill" });
    const answers = async (count: number, mask: number) => { for (let i = 0; i < count; i++) { clock += 1000; await answer(play, drill.id, mask); } };
    expect(await badges()).toEqual(["D0_3K", "D0_HP", "D0_LP"]);
    await answers(7, 0b01111);
    expect((await trainingService.cards()).find(row => row.label === "D0_HP")).toMatchObject({ alpha: 501, beta: 8 });
    expect(await trainingService.weaknessTargets(deuces.id, 5)).toMatchObject([pair]);
    expect(await badges()).toEqual(["D0_3K"]);
    await answers(9, 0b00011);
    expect(await badges()).toEqual(["D0_3K"]);
    await answers(1, 0b00011);
    expect(await badges()).toEqual(["D0_3K", "D0_HP", "D0_LP"]);
    await answers(1, 0b01111); // a new mistake brings it back
    expect(await badges()).toEqual(["D0_3K"]);
    // The same while a quiet session has answered a hand of the pair, whatever its answer.
    await answers(10, 0b00011);
    const quiet = await sessionService.start({ machineId: machine.id, mode: "free_play", feedbackMode: "silent_report" });
    const row = (await db.table("decisions").toArray()).at(-1);
    await db.table("decisions").put({ ...row, id: newId(), handId: newId(), sessionId: quiet.id, createdAt: clock += 1000, bestLabel: "D0_LP" });
    expect(await badges()).toEqual(["D0_3K"]);
  }, 60_000);
  it("every answer changes what the pages watch, also in the same millisecond or after the clock moved back", async () => {
    const { answers, badge } = await realEngine();
    const version = () => trainingService.version(table.familyId);
    await answers(plain, 500);
    expect(await badge()).toBe(true);
    const at = clock;
    for (const [hand, chosen] of [[plain, undefined], [tempting, pair.chosenLabel]] as const) for (const now of [at, at - 3_600_000]) {
      clock = now;
      await answers(hand, 1, chosen);
      const before = await version();
      clock = now; // the next answer's card gets the time this one's did
      await answers(hand, 1, chosen);
      expect(await version()).not.toBe(before);
    }
    expect(await badge()).toBe(false);
  }, 60_000);
  it("nothing about an open quiet session shows: its answers never bring Mastered or take it away", async () => {
    const { machine, answers, badge } = await realEngine();
    await answers(plain, 500);
    const quiet = await sessionService.start({ machineId: machine.id, mode: "free_play", feedbackMode: "silent_report" });
    for (const chosen of [undefined, pair.chosenLabel]) {
      await answers(tempting, 1, chosen, { sessionId: quiet.id });
      expect(await badge()).toBe(false); // right or wrong, the same
      expect(await trainingService.weaknessTargets(table.id, 5)).toEqual([]);
    }
    await sessionService.close(quiet.id);
    expect(await trainingService.weaknessTargets(table.id, 5)).toMatchObject([pair]);
  }, 60_000);
  it("hides a pair whose run counts a variant answered in a quiet session, and a hand whose tied best hold has another name", async () => {
    await setup();
    const quiet = { bestLabel: "4FL|pen:straight", paytableId: table.id, coins: 5, canonicalHandId: 1 };
    const session = await sessionService.start({ machineId: (await machineService.list())[0].id, mode: "free_play", feedbackMode: "silent_report" });
    await db.table("decisions").put({ id: newId(), sessionId: session.id, deletedAt: null, createdAt: clock, ...quiet });
    vi.mocked(trainingService.canonicalLabels).mockResolvedValue(["HP"]);
    await db.table("categoryMastery").bulkPut(["4FL", "HP", "2P", "LP"].map(label => ({ ...card(label, clock + 9e9), alpha: 80, beta: 1 })));
    vi.spyOn(statsService, "report").mockResolvedValue({ confusion: ["4FL", "HP", "2P"].map(label => ({ bestLabel: label, chosenLabel: "x", weightedEvLost: 1 })) } as never);
    // Fixed or not, the 4FL and HP pairs look the same.
    for (const run of [10, 0]) {
      vi.mocked(trainingService.pairStreaks).mockImplementation(async (_id, _coins, pairs) => pairs.map(item => item.correct === "2P" ? 10 : run));
      const { targets, open } = await trainingService.mistakes(table.id, 5);
      expect(targets).toEqual([]);
      expect((await trainingService.cards()).filter(row => mastered(row, open)).map(row => row.label).sort()).toEqual(["2P", "LP"]);
    }
  });
  it("checks every graduated type's pairs, however far down the list, in one read; a pair never dealt here doesn't count", async () => {
    await setup();
    await db.table("categoryMastery").bulkPut(["B30", "B35", "B38"].map(label => ({ ...card(label, clock), alpha: 80, beta: 1 })));
    vi.spyOn(statsService, "report").mockResolvedValue({ confusion: Array.from({ length: 40 }, (_, i) => ({ bestLabel: `B${i}`, chosenLabel: "c", weightedEvLost: 1e-9 * (100 - i) })) } as never);
    vi.mocked(trainingService.pairStreaks).mockClear().mockImplementation(async (_id, _coins, pairs) => pairs.map(item => item.correct === "B35" ? 10 : item.correct === "B38" ? null : 0));
    const { targets, open } = await trainingService.mistakes(table.id, 5);
    expect(targets.map(target => target.bestLabel)).toEqual(["B0", "B1", "B2", "B3", "B4"]); // costliest first, as before
    expect([open.has("B30"), open.has("B35"), open.has("B38")]).toEqual([true, false, false]);
    expect(trainingService.pairStreaks).toHaveBeenCalledTimes(1);
  });
});
