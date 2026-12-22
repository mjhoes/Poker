import type { HeldExtras, Records } from "@perfect-draw/shared";

/*
 * Adaptive training's arithmetic (docs/15-ADAPTIVE-TRAINING-PLAN.md), pure and unit-tested: FSRS spaced repetition,
 * each card's mastery, the order of today's review, and the Weakness Trainer's mix.
 */

export type Card = Records["categoryMastery"];
const DAY_MS = 86_400_000;
export const RELEARN_MS = 10 * 60_000;

/* ---------- FSRS v4.5 (default weights, 90% target recall) ---------- */
const W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755] as const;
const DECAY = -0.5, FACTOR = 19 / 81;
/** 1 = Again (wrong), 3 = Good (right). Hard and Easy aren't used: a hold is right or it isn't. */
export type Grade = 1 | 3;
const clampD = (d: number) => Math.min(10, Math.max(1, d));
export const retrievability = (elapsedDays: number, stability: number) => (1 + FACTOR * Math.max(0, elapsedDays) / stability) ** DECAY;
const initialDifficulty = (grade: Grade) => clampD(W[4] - (grade - 3) * W[5]);
export function fsrsSchedule(previous: { stability: number; difficulty: number; lastReviewedAt: number } | null, grade: Grade, at: number) {
  let stability: number, difficulty: number;
  if (!previous) {
    stability = W[grade - 1];
    difficulty = initialDifficulty(grade);
  } else {
    const r = retrievability((at - previous.lastReviewedAt) / DAY_MS, previous.stability);
    const d = previous.difficulty;
    stability = grade === 1
      ? Math.min(previous.stability, W[11] * d ** -W[12] * ((previous.stability + 1) ** W[13] - 1) * Math.exp(W[14] * (1 - r)))
      : previous.stability * (1 + Math.exp(W[8]) * (11 - d) * previous.stability ** -W[9] * (Math.exp(W[10] * (1 - r)) - 1));
    difficulty = clampD(W[7] * initialDifficulty(3) + (1 - W[7]) * (d - W[6] * (grade - 3)));
  }
  // At 90% target recall the interval equals the stability (in days); a wrong answer comes back in 10 minutes.
  const dueAt = grade === 1 ? at + RELEARN_MS : at + Math.max(1, Math.round(stability)) * DAY_MS;
  return { stability, difficulty, dueAt };
}

/* ---------- Cards ---------- */
export type Answer = { familyId: string; label: string; correct: boolean; /** EV lost per coin bet. */ evLossPerCoin: number; at: number };
export const mistakes = (card: Pick<Card, "beta">) => card.beta - 1;
export const handsSeen = (card: Pick<Card, "alpha" | "beta">) => card.alpha + card.beta - 2;
/** Beta(1,1) posterior mean of the mistake rate. */
export const errorRate = (card: Pick<Card, "alpha" | "beta">) => card.beta / (card.alpha + card.beta);
/** What the card costs per hand dealt in it: mistake rate × average EV lost per mistake (per coin). */
export const priority = (card: Pick<Card, "alpha" | "beta" | "evLostTotal">) => mistakes(card) > 0 ? errorRate(card) * card.evLostTotal / mistakes(card) : 0;
/** Mistakes under 2% (posterior) over 30+ hands, whatever the hands: easy ones can outweigh a rare one missed every time. */
export const graduated = (card: Pick<Card, "alpha" | "beta">) => handsSeen(card) >= 30 && errorRate(card) < 0.02;
/** Mastered on a table at a bet: graduated, with no mistake still to fix there (`open`, from `trainingService.mistakes`). */
export const mastered = (card: Pick<Card, "label" | "alpha" | "beta">, open: ReadonlySet<string>) => graduated(card) && !open.has(card.label);
/** Whether a category is `kind` or, when `kind` is a base name, one of its variants ("4FL|pen:straight" is a "4FL"). */
export const ofKind = (label: string, kind: string) => label === kind || label.split("|")[0] === kind;

/**
 * A first decision updates its category's card. Counts always change. The schedule changes when the card is new or due
 * (a scheduled review), or when the answer is wrong (a lapse: back in 10 minutes); a right answer before the card is
 * due leaves the schedule alone.
 */
export function applyAnswer(card: Card | undefined, answer: Answer, newId: () => string): Card {
  const grade: Grade = answer.correct ? 3 : 1;
  if (!card) {
    const schedule = fsrsSchedule(null, grade, answer.at);
    return {
      id: newId(), updatedAt: answer.at, deletedAt: null, familyId: answer.familyId as Card["familyId"], label: answer.label,
      alpha: 1 + (answer.correct ? 1 : 0), beta: 1 + (answer.correct ? 0 : 1), lastSeenAt: answer.at,
      fsrsStability: schedule.stability, fsrsDifficulty: schedule.difficulty, dueAt: schedule.dueAt,
      evLostTotal: answer.correct ? 0 : answer.evLossPerCoin, reps: 1, lapses: 0, lastReviewedAt: answer.at,
    };
  }
  const counts = {
    alpha: card.alpha + (answer.correct ? 1 : 0), beta: card.beta + (answer.correct ? 0 : 1),
    evLostTotal: card.evLostTotal + (answer.correct ? 0 : answer.evLossPerCoin), lastSeenAt: answer.at, updatedAt: answer.at,
  };
  if (card.dueAt > answer.at && answer.correct) return { ...card, ...counts };
  const schedule = fsrsSchedule(card.lastReviewedAt === null ? null
    : { stability: card.fsrsStability, difficulty: card.fsrsDifficulty, lastReviewedAt: card.lastReviewedAt }, grade, answer.at);
  return {
    ...card, ...counts, fsrsStability: schedule.stability, fsrsDifficulty: schedule.difficulty, dueAt: schedule.dueAt,
    reps: card.reps + 1, lapses: card.lapses + (answer.correct ? 0 : 1), lastReviewedAt: answer.at,
  };
}

/* ---------- Today's review ---------- */
export const startOfDay = (at: number) => { const date = new Date(at); date.setHours(0, 0, 0, 0); return date.getTime(); };
/**
 * Which of a game's cards a table can review. `available`: the categories that are a best hold on the table at its bet
 * (a family-wide card for any other can't be dealt there). `hidden`: categories holding answers from an open session
 * with quiet feedback, kept out of sight (and out of review) until it closes.
 */
export type ReviewScope = { available?: ReadonlySet<string>; hidden?: ReadonlySet<string> };
export const reviewable = (card: Card, scope: ReviewScope) =>
  (!scope.available || scope.available.has(card.label)) && !scope.hidden?.has(card.label);
/** A game's cards that a table can review now, in review order: most costly first, then the longest overdue. */
export function dueCards(cards: readonly Card[], familyId: string, now: number, scope: ReviewScope = {}) {
  return cards.filter(card => card.familyId === familyId && card.deletedAt == null && reviewable(card, scope) && card.dueAt <= now)
    .sort((a, b) => priority(b) - priority(a) || a.dueAt - b.dueAt || a.label.localeCompare(b.label));
}
/**
 * What Today's review holds on a table now (docs/21-REVIEW-AND-WEAKNESS.md): the cards due, those due later today and
 * after today within the week, and the categories the table deals that you've rarely or never had (fewer than RARE_HANDS hands).
 */
export function reviewQueue(cards: readonly Card[], familyId: string, now: number, scope: ReviewScope = {}, catalog: readonly LabelInfo[] = []) {
  const mine = cards.filter(card => card.familyId === familyId && card.deletedAt == null && reviewable(card, scope));
  const seen = new Map(mine.map(card => [card.label, card]));
  return {
    due: dueCards(cards, familyId, now, scope),
    dueToday: mine.filter(card => card.dueAt < startOfDay(now) + DAY_MS).length,
    /** Due after today, within the next week. */
    comingDue: mine.filter(card => card.dueAt >= startOfDay(now) + DAY_MS && card.dueAt <= now + 7 * DAY_MS).length,
    rarelySeen: catalog.filter(info => !scope.hidden?.has(info.label) && handsSeen(seen.get(info.label) ?? { alpha: 1, beta: 1 }) < RARE_HANDS).length,
  };
}

/* ---------- A review session's hands ---------- */
/**
 * A category a table deals: how often it's the best hold (share of all deals) and what a mistake on it costs on
 * average (the gap between its best and second-best hold, credits per coin bet).
 */
export type LabelInfo = { label: string; frequency: number; meanGap: number };
/** Why a review hand was dealt. */
export type ReviewReason = "due" | "retry" | "ahead" | "rare" | "ordinary";
export type ReviewPick = { label: string | null; reason: ReviewReason; tries: number };
export type ReviewState = {
  /** Hands in this review (it ends after this many first answers; "Another round" adds more). */
  length: number; answered: number;
  /** The hand in play: what it reviews and why. */
  pending: ReviewPick | null;
  /** Missed in this session, to deal again RETRY_AFTER hands later (`at` = answers so far when missed). */
  missed: { label: string; at: number; tries: number }[];
  /** Categories already dealt in this session for themselves (due, a retry, coming due, rarely seen): each at most once, apart from retries. */
  dealt: string[];
  /** Due cards reviewed, and first answers that were mistakes, in this session. */
  dueReviewed: number; mistakes: number;
};
/** A miss comes back this many hands later, up to MAX_RETRIES times; after that, its card is due again in 10 minutes. */
export const RETRY_AFTER = 3, MAX_RETRIES = 2;
/** Fewer hands than this and a category counts as rarely seen. */
export const RARE_HANDS = 5;
/** Once the due cards are done: this share of hands are ordinary deals; the rest split between coming due and rarely seen. */
export const ORDINARY_SHARE = 0.15;
export const newReviewState = (length: number): ReviewState => ({ length, answered: 0, pending: null, missed: [], dealt: [], dueReviewed: 0, mistakes: 0 });

/**
 * The next review hand, or null once the review's hands are done. In order:
 * 1. a miss from this session, RETRY_AFTER hands after it;
 * 2. a due card (most costly first), each once;
 * 3. otherwise ORDINARY_SHARE an ordinary deal, else (half and half, each standing in when the other has none):
 *    the card coming due soonest, or a rarely seen category, weighted by meanGap × √frequency (costly when it comes,
 *    and not so rare it hardly matters).
 * A hand dealt early, answered right, doesn't move its card's schedule (applyAnswer); a miss reschedules it.
 * `cards`: the game's cards on this table (reviewable). `catalog`: the categories the table deals.
 */
export function reviewPick(state: ReviewState, cards: readonly Card[], catalog: readonly LabelInfo[], now: number, random: () => number): ReviewPick | null {
  if (state.answered >= state.length) return null;
  const retry = state.missed.find(miss => state.answered - miss.at >= RETRY_AFTER);
  if (retry) return { label: retry.label, reason: "retry", tries: retry.tries };
  const taken = new Set([...state.dealt, ...state.missed.map(miss => miss.label)]);
  const due = cards.filter(card => card.dueAt <= now && !taken.has(card.label))
    .sort((a, b) => priority(b) - priority(a) || a.dueAt - b.dueAt || a.label.localeCompare(b.label))[0];
  if (due) return { label: due.label, reason: "due", tries: 0 };
  if (random() < ORDINARY_SHARE) return { label: null, reason: "ordinary", tries: 0 };
  const ahead = cards.filter(card => card.dueAt > now && !taken.has(card.label)).sort((a, b) => a.dueAt - b.dueAt || a.label.localeCompare(b.label))[0];
  const seen = new Map(cards.map(card => [card.label, card]));
  const rare = catalog.filter(info => !taken.has(info.label) && handsSeen(seen.get(info.label) ?? { alpha: 1, beta: 1 }) < RARE_HANDS)
    .map(info => ({ label: info.label, weight: info.meanGap * Math.sqrt(info.frequency) })).filter(item => item.weight > 0);
  const pickRare = () => {
    let point = random() * rare.reduce((sum, item) => sum + item.weight, 0);
    return rare.find(item => (point -= item.weight) < 0) ?? rare[rare.length - 1];
  };
  const preferAhead = random() < 0.5;
  if (ahead && (preferAhead || !rare.length)) return { label: ahead.label, reason: "ahead", tries: 0 };
  if (rare.length) return { label: pickRare().label, reason: "rare", tries: 0 };
  return { label: null, reason: "ordinary", tries: 0 };
}
/** A review hand was dealt for `pick`. */
export function reviewDealt(state: ReviewState, pick: ReviewPick): ReviewState {
  return {
    ...state, pending: pick,
    missed: pick.reason === "retry" ? state.missed.filter(miss => miss.label !== pick.label) : state.missed,
    dealt: pick.label && !state.dealt.includes(pick.label) ? [...state.dealt, pick.label] : state.dealt,
  };
}
/** The first answer to a review hand, whose best hold was `bestLabel`. A miss comes back later in the session. */
export function reviewAnswer(state: ReviewState, bestLabel: string, correct: boolean): ReviewState {
  if (!state.pending) return state;
  const answered = state.answered + 1, tries = state.pending.reason === "retry" ? state.pending.tries + 1 : 1;
  const again = !correct && tries <= MAX_RETRIES && !state.missed.some(miss => miss.label === bestLabel);
  return {
    ...state, answered, pending: null,
    missed: again ? [...state.missed, { label: bestLabel, at: answered, tries }] : state.missed,
    dueReviewed: state.dueReviewed + (state.pending.reason === "due" ? 1 : 0),
    mistakes: state.mistakes + (correct ? 0 : 1),
  };
}

/* ---------- What each deal trains ---------- */
/**
 * A Weakness Trainer target: a confusion pair (the right hold, and the hold you chose instead), what it has cost
 * (recency-weighted EV lost), and how many of its hands in a row you've now answered right. `extras` only names it: a
 * pair is its two labels.
 */
export type Target = { bestLabel: string; chosenLabel: string; weight: number; streak: number; extras?: HeldExtras };
/** What the next hand should be: a category (and optionally the hold it's confused with), a close call, or any hand. */
export type DealPick = { labels?: string[]; pairs?: { correct: string; confusedWith: string }[]; closeCallMaxGap?: number; reason: "weakness" | "review" | "random" | "close_call"; target?: number };
/** A pair is fixed, and leaves the Weakness Trainer, after this many of its hands in a row answered right. */
export const PAIR_FIXED_STREAK = 10;
/** The Weakness Trainer re-reads your costliest mistakes every this many hands. */
export const TARGETS_REFRESH_HANDS = 25;
/** The Weakness Trainer's mix: 70% a weakness pair (by weight), 10% a due review card, 20% any real hand. */
export const WEAKNESS_SHARE = 0.7, WEAKNESS_DUE_SHARE = 0.1;
export function weaknessPick(targets: readonly Target[], due: Card | null, random: () => number): DealPick {
  const roll = random();
  const total = targets.reduce((sum, target) => sum + target.weight, 0);
  if (roll < WEAKNESS_SHARE && targets.length && total > 0) {
    let point = random() * total;
    let index = targets.findIndex(item => (point -= item.weight) < 0);
    if (index < 0) index = targets.length - 1;
    const target = targets[index];
    return { labels: [target.bestLabel], pairs: [{ correct: target.bestLabel, confusedWith: target.chosenLabel }], reason: "weakness", target: index };
  }
  if (roll < WEAKNESS_SHARE + WEAKNESS_DUE_SHARE && due) return { labels: [due.label], reason: "review" };
  return { reason: "random" };
}
/** At most this many fixed pairs are kept on a session. */
export const FIXED_KEEP = 50;
/**
 * The session's fixed pairs with `added` (pairs just fixed) included: one entry per pair (best hold, hold chosen). A pair
 * can come back after a later mistake and be fixed again; it keeps one entry, its latest, moved to the end. Also reads
 * a list saved before this rule as distinct pairs (`addFixed(saved)`).
 */
export function addFixed(existing: readonly Target[] | null = [], added: readonly Target[] = []): Target[] {
  const latest = new Map<string, Target>();
  for (const target of [...(existing ?? []), ...added]) {
    const key = JSON.stringify([target.bestLabel, target.chosenLabel]);
    latest.delete(key);
    latest.set(key, target);
  }
  return [...latest.values()].slice(-FIXED_KEEP);
}
/**
 * The pairs to show as fixed this session: each pair once, and not one that is back on the target list after a later
 * mistake (it shows there, with its new run, until it's fixed again).
 */
export function fixedPairs(training: { targets?: readonly Target[] | null; fixed?: readonly Target[] | null }): Target[] {
  const open = new Set((training.targets ?? []).map(target => JSON.stringify([target.bestLabel, target.chosenLabel])));
  return addFixed(training.fixed ?? []).filter(target => !open.has(JSON.stringify([target.bestLabel, target.chosenLabel])));
}
/**
 * Targets with their runs as history has them now (`streaks[i]` for target i; undefined keeps the saved run). History
 * counts answers from every session, so a run saved in a paused session can be out of date. A pair history already
 * shows as fixed leaves the list. So does one with no run at all (null: the table never deals it at this bet, say after
 * the bet changed), without counting as fixed.
 */
export function reconcileTargets(targets: readonly Target[], streaks: readonly (number | null | undefined)[]): { targets: Target[]; fixed: Target[] } {
  const updated = targets.flatMap((target, index) => {
    const streak = streaks[index];
    return streak === null ? [] : streak === undefined ? [target] : [{ ...target, streak }];
  });
  return { targets: updated.filter(target => target.streak < PAIR_FIXED_STREAK), fixed: updated.filter(target => target.streak >= PAIR_FIXED_STREAK) };
}
/**
 * The first answer to a hand that belongs to targets `indices` (every target whose pair the hand is a hand of, however
 * it was dealt): right adds to each one's run, a mistake resets it. At PAIR_FIXED_STREAK a pair is fixed and leaves the
 * list. The same rule as the runs read from history, so the next re-read agrees.
 */
export function weaknessAnswer(targets: readonly Target[], indices: readonly number[], correct: boolean): { targets: Target[]; fixed: Target[] } {
  const hit = new Set(indices.filter(index => index >= 0 && index < targets.length));
  const updated = targets.map((target, index) => hit.has(index) ? { ...target, streak: correct ? target.streak + 1 : 0 } : target);
  return { targets: updated.filter(target => target.streak < PAIR_FIXED_STREAK), fixed: updated.filter(target => target.streak >= PAIR_FIXED_STREAK) };
}
