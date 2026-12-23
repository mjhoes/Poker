import { describe, expect, it } from "vitest";
import { LADDER_FRESH, LADDER_STREAK, ladderAnswer, ladderNewest, ladderPick, ladderSure, lessonDue, switcherDealt, switcherNext, switcherRoundDealt } from "../src/training/plans";
import type { LadderState, SwitcherState } from "../src/training/plans";

const ladder = (over: Partial<LadderState> = {}): LadderState => ({ tier: "Expert", lines: [0, 1, 3, 4], step: 1, streak: 0, pending: null, answered: null, taught: 0, fresh: 0, progressAt: 0, ...over });
const seeded = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

describe("Strategy Ladder", () => {
  it("after a lesson deals the new line's hands first, then mixes earlier lines in", () => {
    const review = () => 0.99; // would pick an earlier line
    let state = ladder({ step: 3, taught: 3, fresh: LADDER_FRESH });
    for (let hand = 0; hand < LADDER_FRESH; hand++) {
      expect(ladderPick(state, review)).toEqual({ line: 3, isNew: true });
      expect(ladderSure(state)).toBe(true);
      const dealt = { ...state, pending: 3 };
      expect(ladderSure(dealt)).toBe(true);
      state = ladderAnswer(dealt, hand % 2 === 0, 1); // right or wrong
    }
    expect([state.fresh, ladderSure(state), ladderPick(state, review).isNew]).toEqual([0, false, false]);
    // A lesson passed over because it couldn't load counts the same.
    const skipped = ladder({ step: 3, taught: 2 });
    expect(ladderPick(skipped, review).isNew).toBe(true);
    expect(ladderAnswer({ ...skipped, pending: 3 }, false, 1)).toMatchObject({ taught: 3, fresh: LADDER_FRESH - 1 });
    // Climbing leaves nothing over for the next line, whose own lesson comes first; mixed review has no new line.
    const climbed = ladderAnswer(ladder({ step: 3, taught: 3, fresh: 2, streak: LADDER_STREAK - 1, pending: 3 }), true, 1);
    expect(climbed).toMatchObject({ step: 4, fresh: 0 });
    expect(ladderSure(ladder({ step: 5, fresh: 2 }))).toBe(false);
    // An earlier line's hand, dealt before this version, is never said to be the new one's; step 1 has only its own line.
    expect(ladderSure(ladder({ step: 3, taught: 3, fresh: 2, pending: 1 }))).toBe(false);
    expect(ladderSure(ladder({ taught: 1 }))).toBe(true);
  });
  it("starts on the first line only, then mixes 60% newest with even review of the lines before", () => {
    expect(ladderPick(ladder(), () => 0.99)).toEqual({ line: 0, isNew: true });
    const random = seeded(), counts = new Map<number, number>();
    for (let i = 0; i < 20_000; i++) { const pick = ladderPick(ladder({ step: 3, taught: 3 }), random); counts.set(pick.line, (counts.get(pick.line) ?? 0) + 1); }
    expect(counts.get(3)! / 20_000).toBeCloseTo(0.6, 1); // the newest of the practicable lines (chart line 3; line 2 is skipped)
    expect(counts.get(0)! / 20_000).toBeCloseTo(0.2, 1);
    expect(counts.get(1)! / 20_000).toBeCloseTo(0.2, 1);
    expect(counts.has(4)).toBe(false); // not unlocked yet
  });
  it("climbs after four right in a row on the newest line; a mistake there resets the run; review answers don't count", () => {
    let state = ladder({ step: 2 });
    for (let i = 0; i < LADDER_STREAK - 1; i++) state = ladderAnswer({ ...state, pending: 1 }, true, 1);
    expect([state.step, state.streak, state.pending, state.progressAt]).toEqual([2, 3, null, 1]);
    state = ladderAnswer({ ...state, pending: 0 }, false, 1); // a review mistake
    expect([state.step, state.streak]).toEqual([2, 3]);
    expect(ladderAnswer({ ...state, pending: 1 }, false, 1).streak).toBe(0);
    state = ladderAnswer({ ...state, pending: 1 }, true, 1);
    expect([state.step, state.streak, ladderNewest(state)]).toEqual([3, 0, 3]);
    expect(ladderAnswer({ ...state, pending: null }, true, 1)).toEqual({ ...state, pending: null }); // nothing dealt
  });
  it("keeps the answered hand's line as it was dealt, new or review, also when that answer climbs", () => {
    expect(ladderAnswer(ladder({ step: 3, pending: 1 }), true, 1).answered).toEqual({ line: 1, isNew: false });
    expect(ladderAnswer(ladder({ step: 3, pending: 3 }), false, 1).answered).toEqual({ line: 3, isNew: true });
    const climbed = ladderAnswer(ladder({ step: 3, streak: LADDER_STREAK - 1, pending: 3 }), true, 1);
    expect([climbed.step, ladderNewest(climbed), climbed.answered]).toEqual([4, 4, { line: 3, isNew: true }]);
    expect(ladderAnswer(ladder({ step: 5, pending: 4 }), true, 1).answered).toEqual({ line: 4, isNew: false }); // mixed review
  });
  it("a lesson is due before a new line's first hand, once, and never in the middle of a line or in mixed review", () => {
    expect(lessonDue(ladder())).toBe(0);
    expect(lessonDue(ladder({ taught: 1 }))).toBeNull();
    // Unlocking the next practicable line (chart line 3; line 2 is skipped) makes its lesson due.
    const climbed = ladderAnswer(ladder({ step: 2, taught: 2, streak: LADDER_STREAK - 1, pending: 1 }), true, 1);
    expect(lessonDue(climbed)).toBe(3);
    expect(lessonDue({ ...climbed, taught: climbed.step })).toBeNull();
    // A ladder from before lessons (taught 0): not with a run in progress, nor after a miss on the line resets it.
    const old = ladder({ step: 3, streak: 2, taught: 0 });
    expect(lessonDue(old)).toBeNull();
    const missed = ladderAnswer({ ...old, pending: 3 }, false, 1);
    expect([missed.streak, missed.taught, lessonDue(missed)]).toEqual([0, 3, null]);
    // A review hand teaches nothing about the newest line.
    expect(lessonDue(ladderAnswer(ladder({ step: 3, taught: 2, pending: 0 }), true, 1))).toBe(3);
    expect(lessonDue(ladder({ step: 5 }))).toBeNull();
  });
  it("past the last line, reviews every line equally", () => {
    const done = ladder({ step: 5 });
    expect(ladderNewest(done)).toBeNull();
    const random = seeded(7), seen = new Set<number>();
    for (let i = 0; i < 200; i++) { const pick = ladderPick(done, random); expect(pick.isNew).toBe(false); seen.add(pick.line); }
    expect([...seen].sort()).toEqual([0, 1, 3, 4]);
    expect(ladderAnswer({ ...done, pending: 4 }, true, 1).step).toBe(5);
  });
});

describe("Pay Table Switcher", () => {
  const a = "a".repeat(64), b = "b".repeat(64), c = "c".repeat(64);
  it("deals a round's hand on the machine's table, then the same cards on each other table, then a new round", () => {
    let state: SwitcherState = { tables: [a, b, c], round: null };
    expect(switcherNext(state, () => 0.5)).toEqual({ paytableId: a, switcher: { others: [b, c], differ: true } });
    expect(switcherNext(state, () => 0.9)).toEqual({ paytableId: a, switcher: { others: [b, c], differ: false } });
    state = switcherDealt(state, [1, 2, 3, 4, 5], false);
    expect(switcherNext(state, () => 0.5)).toEqual({ paytableId: b, hand: [1, 2, 3, 4, 5] });
    state = switcherDealt(state, [1, 2, 3, 4, 5], true);
    expect(switcherRoundDealt(state)).toBe(false);
    expect(switcherNext(state, () => 0.5)).toEqual({ paytableId: c, hand: [1, 2, 3, 4, 5] });
    state = switcherDealt(state, [1, 2, 3, 4, 5], true);
    expect(switcherRoundDealt(state)).toBe(true);
    expect(switcherNext(state, () => 0.5)).toMatchObject({ paytableId: a, switcher: { others: [b, c] } });
  });
});
