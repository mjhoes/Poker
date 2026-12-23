import Dexie from "dexie";
import { canonicalizeHand } from "@perfect-draw/engine";
import { masterySchema, newId, profileSchema, sessionSchema, uuid } from "@perfect-draw/shared";
import type { GameFamilyId } from "@perfect-draw/engine";
import type { Session } from "@perfect-draw/shared";
import { getLibraryPayTable, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { db, live, requireRecord } from "../data/db";
import {
  applyAnswer, dueCards, graduated, newReviewState, ofKind, PAIR_FIXED_STREAK, reconcileTargets, reviewable, reviewPick, reviewQueue, TARGETS_REFRESH_HANDS, weaknessPick,
} from "../training/core";
import type { Answer, Card, LabelInfo, ReviewPick, ReviewState, Target } from "../training/core";
import { engineClient } from "../worker/client";
import type { DealTarget, LadderTier } from "../worker/engine-api";
import { LADDER_FRESH, ladderPick, switcherNext } from "../training/plans";
import { sessionService } from "./sessions";
import { statsService } from "./statistics";

/*
 * Adaptive training (docs/15-ADAPTIVE-TRAINING-PLAN.md): review cards, today's review, and the plans that pick each
 * Rapid Drill hand. The arithmetic lives in training/core.ts.
 */

/** The Weakness Trainer reads this many candidate pairs' runs at a time. */
const TARGET_BATCH = 15;

/** A review session has dealt all its hands. */
export class ReviewsDoneError extends Error {
  constructor(state: ReviewState) {
    super(`That's this review's ${state.length} hands. Start another round for more, or come back later.`);
  }
}

async function familyOf(paytableId: string): Promise<GameFamilyId> {
  const library = PAY_TABLE_LIBRARY.find(table => table.id === paytableId);
  if (library) return library.familyId;
  const row = await db.records("paytables").get(paytableId);
  if (!row) return getLibraryPayTable(paytableId).familyId;
  return row.familyId as GameFamilyId;
}
async function reviewLength() { return profileSchema.parse(await db.records("profile").get("local")).prefs.reviewLength; }
const allCards = async () => (await db.records("categoryMastery").toArray()).filter(live).map(row => masterySchema.parse(row));
/**
 * A game's categories answered in sessions still open with quiet feedback (Rapid Drill always shows its grades, so it is
 * never quiet). Their cards and mistakes already hold those answers, so they stay out of sight on Train (the cards, the
 * review, the Weakness Trainer's targets) until the session closes and its report shows the results.
 */
async function quietAnswers(familyId: string) {
  const open = (await db.records("sessions").toArray()).filter(session => live(session) && session.status !== "closed" &&
    session.mode !== "drill" && session.state.feedbackMode === "silent_report");
  const ids: string[] = [];
  for (const session of open) if (await familyOf(session.machineSnapshot.paytableId) === familyId) ids.push(session.id);
  return ids.length ? db.records("decisions").where("sessionId").anyOf(ids).filter(live).toArray() : [];
}
const quietLabels = async (familyId: string) => new Set((await quietAnswers(familyId)).map(row => row.bestLabel));
/** A table at a bet, for review: its game, the categories it can deal, and each one's frequency and cost. */
export type TrainingTable = { familyId: string; available: ReadonlySet<string>; catalog: readonly LabelInfo[] };
/**
 * What a training session's next deal asks the engine for (`target`), and what the plan records when it's dealt: a
 * review hand's reason, or the Weakness Trainer target it practices (and its targets, when they were just re-read).
 */
export type TrainingDeal = {
  target: DealTarget;
  review?: { pick: ReviewPick; state: ReviewState };
  /**
   * The Weakness Trainer: the targets as of this deal (re-read, or their runs brought up to date from history), the
   * target the hand was dealt for (an index into them), pairs history showed as fixed meanwhile, and when re-read.
   */
  weakness?: { target: number | null; targets: Target[]; fixed: Target[]; refreshedAt?: number };
};

/** Call inside the decision's transaction (it must include categoryMastery): a first decision updates its card. */
export async function recordAnswer(answer: Answer) {
  const transaction = Dexie.currentTransaction;
  if (transaction?.mode !== "readwrite" || !transaction.storeNames.includes("categoryMastery")) throw new Error("Card updates must share the decision's transaction.");
  const existing = await db.records("categoryMastery").where("[familyId+label]").equals([answer.familyId, answer.label]).first();
  const card = existing && live(existing) ? masterySchema.parse(existing) : undefined;
  await db.records("categoryMastery").put(masterySchema.parse(applyAnswer(card, answer, newId)));
}

/** Behind `weaknessTargets` and `mistakes`: `open` covers the graduated categories only when `forMastered`. */
async function readMistakes(paytableId: string, coins: number, forMastered: boolean): Promise<{ targets: Target[]; open: ReadonlySet<string> }> {
  const familyId = await familyOf(paytableId);
  const report = await statsService.report({ paytableId, coins: coins as 1 | 2 | 3 | 4 | 5, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const types = new Set(forMastered ? (await allCards()).filter(card => card.familyId === familyId && graduated(card)).map(card => card.label) : []);
  const quiet = await quietAnswers(familyId), here = quiet.filter(row => row.paytableId === paytableId && row.coins === coins);
  // Statistics files a tied best hold under its canonical name, which can differ from the one the answer was saved with.
  const hidden = new Set([...quiet.map(row => row.bestLabel),
    ...(here.length ? await trainingService.canonicalLabels(paytableId, coins, here.map(row => row.canonicalHandId)) : [])]);
  const costly = report.confusion.filter(pair => pair.weightedEvLost > 0).sort((a, b) => b.weightedEvLost - a.weightedEvLost);
  // A pair's run also counts its hold's variants, so a quiet answer to one of those could show too.
  const isHidden = (pair: { bestLabel: string }) => [...hidden].some(label => ofKind(label, pair.bestLabel));
  // The types whose cards hold a pair's mistakes: a tied hand's answer counts on the card of the name it was saved with.
  const typesOf = (pair: (typeof costly)[number]) => [pair.bestLabel, ...pair.savedAs ?? []];
  const candidates = costly.filter(pair => !isHidden(pair)), open = new Set([...hidden, ...costly.filter(isHidden).flatMap(typesOf)]);
  const streaks = new Map<(typeof candidates)[number], number | null>();
  const read = async (pairs: typeof candidates) => {
    if (!pairs.length) return;
    const found = await trainingService.pairStreaks(paytableId, coins, pairs.map(pair => ({ correct: pair.bestLabel, confusedWith: pair.chosenLabel })), PAIR_FIXED_STREAK);
    pairs.forEach((pair, index) => streaks.set(pair, found[index]));
  };
  // The graduated types' runs come with the first batch: each call can walk far back through history, so one is cheaper.
  await read(candidates.filter((pair, index) => index < TARGET_BATCH || typesOf(pair).some(label => types.has(label))));
  // Then a batch at a time until five unfixed pairs are found: fixing the costliest pairs brings on the next ones.
  const targets: Target[] = [];
  for (let at = 0; at < candidates.length && targets.length < 5; at += TARGET_BATCH) {
    const batch = candidates.slice(at, at + TARGET_BATCH);
    await read(batch.filter(pair => !streaks.has(pair)));
    for (const pair of batch) {
      const streak = streaks.get(pair)!;
      if (streak !== null && streak < PAIR_FIXED_STREAK) targets.push({ bestLabel: pair.bestLabel, chosenLabel: pair.chosenLabel, weight: pair.weightedEvLost, streak, extras: pair.extras });
    }
  }
  for (const [pair, streak] of streaks) if (streak !== null && streak < PAIR_FIXED_STREAK) for (const label of typesOf(pair)) if (types.has(label)) open.add(label);
  return { targets: targets.slice(0, 5), open };
}

export const trainingService = {
  cards: allCards,
  familyOf,
  quietLabels,
  /**
   * Changes when any of a game's cards is answered or a quiet session closes: what `mistakes` depends on. Every answer adds
   * one to its card's right or wrong count; the times alone can stay the same (one millisecond, or a clock moved back).
   */
  async version(familyId: string, hidden?: ReadonlySet<string>) {
    const mine = (await allCards()).filter(card => card.familyId === familyId);
    const total = (of: (card: Card) => number) => mine.reduce((sum, card) => sum + of(card), 0);
    return `${total(card => card.alpha)}:${total(card => card.beta)}:${mine.reduce((latest, card) => Math.max(latest, card.updatedAt), 0)}:${mine.length}:${[...hidden ?? await quietLabels(familyId)].sort().join("\t")}`;
  },
  /** The categories that are a best hold on a table at a bet (the only cards it can review), with frequency and cost. */
  catalogOn: (paytableId: string, coins: number): Promise<LabelInfo[]> => engineClient().labelCatalog(paytableId, coins),
  /** Each confusion pair's run of right answers on its hands, up to `limit`, or null when the table never deals it (the Weakness Trainer). */
  pairStreaks: (paytableId: string, coins: number, pairs: { correct: string; confusedWith: string }[], limit: number) =>
    engineClient().pairStreaks(paytableId, coins, pairs, limit),
  /** The best holds Statistics files these hands under on a table at a bet. */
  canonicalLabels: (paytableId: string, coins: number, canonicalHandIds: readonly number[]) => engineClient().canonicalLabels(paytableId, coins, canonicalHandIds),
  /** Which Weakness Trainer targets a dealt hand belongs to (by its canonical analysis), as target indices. */
  async pairHits(paytableId: string, coins: number, hand: readonly number[], targets: readonly Target[]) {
    if (!targets.length) return [];
    const hits = await engineClient().pairHits(paytableId, coins, canonicalizeHand([...hand]).id, targets.map(target => ({ correct: target.bestLabel, confusedWith: target.chosenLabel })));
    return hits.flatMap((hit, index) => hit ? [index] : []);
  },
  /** Targets with their runs read from history (every session's first answers), without any now fixed or that can't be dealt here. */
  async currentRuns(paytableId: string, coins: number, targets: readonly Target[]) {
    if (!targets.length) return { targets: [], fixed: [] };
    const streaks = await trainingService.pairStreaks(paytableId, coins, targets.map(target => ({ correct: target.bestLabel, confusedWith: target.chosenLabel })), PAIR_FIXED_STREAK);
    return reconcileTargets(targets, streaks);
  },
  async table(paytableId: string, coins: number): Promise<TrainingTable> {
    const catalog = await trainingService.catalogOn(paytableId, coins);
    return { familyId: await familyOf(paytableId), available: new Set(catalog.map(info => info.label)), catalog };
  },
  /**
   * Today's review on a table: its game's due cards that it can deal (costliest first), how many come due in the next
   * week, and how many of its categories you've rarely or never had, leaving out cards hidden by an open quiet session
   * (`hidden`).
   */
  async queue(table: TrainingTable, now = Date.now()) {
    const hidden = await quietLabels(table.familyId);
    const queue = reviewQueue(await allCards(), table.familyId, now, { available: table.available, hidden }, table.catalog);
    return { ...queue, hidden, length: await reviewLength() };
  },
  /**
   * The Weakness Trainer's targets on a table: Statistics' costliest confusion pairs (recency-weighted EV lost), at most
   * five, leaving out:
   * - pairs you've fixed: their last PAIR_FIXED_STREAK hands in a row answered right (a new mistake brings one back);
   * - pairs this table never deals at this bet (there'd be nothing to practice);
   * - categories answered in an open quiet session (any change there could show its results).
   * Each comes with its current run of right answers. How well you do on the whole hand type doesn't matter: a rare
   * situation missed every time hides behind the type's easy hands.
   */
  weaknessTargets: async (paytableId: string, coins: number): Promise<Target[]> => (await readMistakes(paytableId, coins, false)).targets,
  /**
   * The targets, and what "Mastered" checks (`mastered`), from one read of history: the graduated hand types with a
   * mistake on this table at this bet still to fix (any graded mistake, however small or old), and those an open quiet
   * session may have touched, whatever its answers were.
   */
  mistakes: (paytableId: string, coins: number) => readMistakes(paytableId, coins, true),
  /** A table's chart for the Strategy Ladder (built the first time for a custom table). */
  ladderChart: (paytableId: string, tier: LadderTier) => engineClient().ladderChart(paytableId, tier),
  /** The example a line's lesson shows, from the engine (null: the line has no deal to practice). */
  ladderExample: (paytableId: string, tier: LadderTier, line: number) => engineClient().ladderExample(paytableId, tier, line),
  /**
   * The lesson for a ladder's step was read, the first time or again: its hands can be dealt, and the next ones all practice
   * its line. Not an answer: nothing else changes, not even which ladder is the latest (`progressAt`).
   */
  async lessonRead(sessionId: string, step: number) {
    uuid.parse(sessionId);
    return db.transaction("rw", db.records("sessions"), async () => {
      const session = await requireRecord("sessions", sessionId), ladder = session.training?.ladder;
      if (!ladder) throw new Error("Only a Strategy Ladder has lessons.");
      if (session.status === "closed" || ladder.step !== step || ladder.taught >= step && ladder.fresh === LADDER_FRESH) return session; // A second tap, or another tab.
      const next = sessionSchema.parse({ ...session, updatedAt: Date.now(), training: { ...session.training, ladder: { ...ladder, taught: Math.max(ladder.taught, step), fresh: LADDER_FRESH } } });
      await db.records("sessions").put(next);
      return next;
    });
  },
  /** How often the best hold differs between a table and each other table, at a bet (for the Pay Table Switcher). */
  switcherDiffer: (paytableId: string, others: string[], coins: number) => engineClient().switcherDiffer(paytableId, others, coins),
  /** Strategy Ladder progress on a pay table's chart: the ladder with the newest progress, or null before the first. */
  async ladderProgress(paytableId: string, tier: LadderTier) {
    const sessions = (await db.records("sessions").toArray()).filter(session => live(session) &&
      session.training?.kind === "ladder" && session.training.ladder?.tier === tier && session.machineSnapshot.paytableId === paytableId);
    // The newest progress wins, whatever happened to the sessions since (closing an old one changes only its updatedAt).
    const latest = sessions.sort((a, b) => b.training!.ladder!.progressAt - a.training!.ladder!.progressAt)[0];
    return latest ? { ...latest.training!.ladder!, sessionId: latest.id, open: latest.status !== "closed" } : null;
  },
  /** Starts a training session (Rapid Drill) on a machine. */
  async start(input: { machineId: string; kind: "review" | "weakness" | "close_calls"; closeCallPerCoin?: number }
    | { machineId: string; kind: "ladder"; tier: LadderTier; restart?: boolean }
    | { machineId: string; kind: "switcher"; compareWith: string[] }) {
    uuid.parse(input.machineId);
    const machine = await requireRecord("machines", input.machineId);
    if (input.kind === "ladder") {
      const chart = await trainingService.ladderChart(machine.paytableId, input.tier);
      const lines = chart.lines.flatMap((line, index) => line.dealable ? [index] : []);
      if (!lines.length) throw new Error("No line of this chart can be practiced on this table.");
      // Carry on from the latest ladder on this chart, unless it was rebuilt differently or you start over.
      const previous = input.restart ? null : await trainingService.ladderProgress(machine.paytableId, input.tier);
      const resume = previous && previous.lines.join(",") === lines.join(",") ? previous : null;
      return sessionService.start({
        machineId: machine.id, mode: "drill",
        training: { kind: "ladder", keepGoing: false, ladder: { tier: input.tier, lines, step: resume?.step ?? 1, streak: resume?.streak ?? 0, taught: resume?.taught ?? 0, fresh: resume?.fresh ?? 0, pending: null, answered: null, progressAt: Date.now() } },
      });
    }
    if (input.kind === "switcher") {
      const others = [...new Set(input.compareWith)];
      if (!others.length || others.length > 2) throw new Error("Choose one or two other pay tables.");
      if (others.includes(machine.paytableId)) throw new Error("Choose pay tables other than this machine's.");
      const familyId = await familyOf(machine.paytableId);
      for (const other of others) if (await familyOf(other) !== familyId) throw new Error("The Pay Table Switcher compares tables of the same game.");
      return sessionService.start({
        machineId: machine.id, mode: "drill",
        training: { kind: "switcher", keepGoing: false, switcher: { tables: [machine.paytableId, ...others], round: null } },
      });
    }
    const targets = input.kind === "weakness" ? await trainingService.weaknessTargets(machine.paytableId, machine.coins) : undefined;
    return sessionService.start({
      machineId: machine.id, mode: "drill",
      training: {
        kind: input.kind, keepGoing: false, targets, targetsAt: targets ? 0 : undefined,
        review: input.kind === "review" ? newReviewState(await reviewLength()) : undefined,
        closeCallPerCoin: input.kind === "close_calls" ? input.closeCallPerCoin ?? 0.1 : undefined,
      },
    });
  },
  /**
   * What the next hand in a training session should be, and what its plan records when it's dealt. A review session
   * whose hands are all dealt throws ReviewsDoneError.
   */
  async nextDeal(session: Session, coins: number, random: () => number = Math.random): Promise<TrainingDeal> {
    const training = session.training!;
    if (training.kind === "close_calls") return { target: { closeCallMaxGap: (training.closeCallPerCoin ?? 0.1) * coins } };
    if (training.kind === "ladder") return { target: { ladder: { tier: training.ladder!.tier, line: ladderPick(training.ladder!, random).line } } };
    if (training.kind === "switcher") return { target: switcherNext(training.switcher!, random) };
    const table = await trainingService.table(session.machineSnapshot.paytableId, coins);
    const hidden = await quietLabels(table.familyId);
    const scope = { available: table.available, hidden };
    const cards = (await allCards()).filter(card => card.familyId === table.familyId && reviewable(card, scope));
    if (training.kind === "review") {
      // A review session from before reviews had a set length starts one now.
      const state = training.review ?? newReviewState(await reviewLength());
      const pick = reviewPick(state, cards, table.catalog.filter(info => !hidden.has(info.label)), Date.now(), random);
      if (!pick) throw new ReviewsDoneError(state);
      // Strict: the category itself or nothing, so an answer always reviews the card it was dealt for.
      return { target: pick.label ? { labels: [pick.label], strict: true } : {}, review: { pick, state } };
    }
    // The Weakness Trainer re-reads your costliest mistakes every TARGETS_REFRESH_HANDS hands: fixed pairs leave, new ones
    // join. In between, each deal brings the runs up to date from history (answers in other sessions count too).
    let targets: Target[], fixed: Target[] = [], refreshedAt: number | undefined;
    if (session.summary.hands - (training.targetsAt ?? 0) >= TARGETS_REFRESH_HANDS) {
      targets = await trainingService.weaknessTargets(session.machineSnapshot.paytableId, coins);
      refreshedAt = session.summary.hands;
    } else ({ targets, fixed } = await trainingService.currentRuns(session.machineSnapshot.paytableId, coins, training.targets ?? []));
    const pick = weaknessPick(targets, dueCards(cards, table.familyId, Date.now(), scope)[0] ?? null, random);
    return { target: { labels: pick.labels, pairs: pick.pairs }, weakness: { target: pick.target ?? null, targets, fixed, refreshedAt } };
  },
  /** Another round of a review session: as many hands again as a review has. */
  async anotherRound(sessionId: string) {
    uuid.parse(sessionId);
    const length = await reviewLength();
    return db.transaction("rw", db.records("sessions"), async () => {
      const session = await requireRecord("sessions", sessionId);
      if (session.training?.kind !== "review") throw new Error("Only a review session has rounds.");
      const review = session.training.review ?? newReviewState(0);
      const next = sessionSchema.parse({ ...session, updatedAt: Date.now(), training: { ...session.training, review: { ...review, length: Math.max(review.length, review.answered) + length } } });
      await db.records("sessions").put(next);
      return next;
    });
  },
  /** Hands in a review session (10–200). */
  async setReviewLength(length: number) {
    await db.transaction("rw", db.records("profile"), async () => {
      const profile = profileSchema.parse(await db.records("profile").get("local"));
      await db.records("profile").put(profileSchema.parse({ ...profile, updatedAt: Date.now(), prefs: { ...profile.prefs, reviewLength: length } }));
    });
  },
};
export type { Card };
