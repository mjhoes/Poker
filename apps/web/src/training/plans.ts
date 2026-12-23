import type { Session } from "@perfect-draw/shared";

/*
 * Round B's plans (docs/16-ADAPTIVE-TRAINING-ROUND-B.md), pure and unit-tested: how the Strategy Ladder climbs a chart
 * and how the Pay Table Switcher walks one hand across its tables.
 */

export type LadderState = NonNullable<NonNullable<Session["training"]>["ladder"]>;
export type SwitcherState = NonNullable<NonNullable<Session["training"]>["switcher"]>;

/** Right answers in a row on the newest line that climb a step. */
export const LADDER_STREAK = 4;
/** At a step past the first: the share of hands on the newest line (the rest review earlier lines). */
export const LADDER_NEW_SHARE = 0.6;
/** Hands right after a lesson that all practice its line, before earlier lines mix in: a rule just read has to fit the hand. */
export const LADDER_FRESH = 2;

/** The chart line (index into the chart) the newest unlocked line is, or null once every line is learned (mixed review). */
export const ladderNewest = (state: Pick<LadderState, "step" | "lines">) => state.step <= state.lines.length ? state.lines[state.step - 1] : null;

/**
 * The newest line, while its lesson still has to be read before a hand of it is dealt; else null. A line you're in the
 * middle of (a run in progress, or a hand of it answered) needs none, even on a ladder from before lessons.
 */
export const lessonDue = (state: LadderState): number | null =>
  state.taught < state.step && !state.streak ? ladderNewest(state) : null;

/** Hands in a row still sure to be the newest line's. A lesson passed over (it couldn't load) counts like one read. */
const freshHands = (state: LadderState) => lessonDue(state) !== null ? LADDER_FRESH : state.fresh;
/** Whether the next hand, or the one in play, is sure to be the newest line's: the player is told so. */
export const ladderSure = (state: LadderState) =>
  ladderNewest(state) !== null && (state.step === 1 || freshHands(state) > 0) && (state.pending === null || state.pending === ladderNewest(state));

/**
 * The next hand's line. Step 1, and the first hands after a lesson: always the newest line. Later: 60% the newest line, 40%
 * one of the earlier lines, each equally often (so rare lines get practice). Past the last line: every line equally often.
 */
export function ladderPick(state: LadderState, random: () => number): { line: number; isNew: boolean } {
  const newest = ladderNewest(state);
  const pickFrom = (count: number) => state.lines[Math.min(count - 1, Math.floor(random() * count))];
  if (newest === null) return { line: pickFrom(state.lines.length), isNew: false };
  if (state.step === 1 || freshHands(state) > 0 || random() < LADDER_NEW_SHARE) return { line: newest, isNew: true };
  return { line: pickFrom(state.step - 1), isNew: false };
}

/**
 * After a first decision on the hand in play (`at`): four right in a row on the newest line climbs a step; a mistake
 * there resets the run. The hand's line stays known (`answered`), as it was when the hand was dealt.
 */
export function ladderAnswer(state: LadderState, correct: boolean, at: number): LadderState {
  if (state.pending === null) return state;
  let { step, streak, taught, fresh } = state;
  const isNew = state.pending === ladderNewest(state);
  if (isNew) {
    fresh = Math.max(0, freshHands(state) - 1);
    taught = Math.max(taught, step);
    streak = correct ? streak + 1 : 0;
    if (streak >= LADDER_STREAK) { step++; streak = 0; fresh = 0; }
  }
  return { ...state, step, streak, taught, fresh, pending: null, answered: { line: state.pending, isNew }, progressAt: at };
}

/** A Switcher round's share of hands whose best hold differs on another table (the rest are any hand). */
export const SWITCHER_DIFFER_SHARE = 0.75;

/** The next Switcher deal: the round's same cards on its next table, or a new round's hand on the machine's table. */
export function switcherNext(state: SwitcherState, random: () => number) {
  const round = state.round;
  if (round && round.next < state.tables.length) return { paytableId: state.tables[round.next], hand: round.hand };
  return { paytableId: state.tables[0], switcher: { others: state.tables.slice(1), differ: random() < SWITCHER_DIFFER_SHARE } };
}
/** After a Switcher deal: a new round starts on the machine's table; a continued one moves to its next table. */
export function switcherDealt(state: SwitcherState, hand: readonly number[], continued: boolean): SwitcherState {
  return continued && state.round
    ? { ...state, round: { hand: state.round.hand, next: state.round.next + 1 } }
    : { ...state, round: { hand: [...hand], next: 1 } };
}
/** Whether the round in play has been dealt on every table (its comparison can show once the last hand is answered). */
export const switcherRoundDealt = (state: SwitcherState) => !!state.round && state.round.next >= state.tables.length;
