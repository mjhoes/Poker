import { describe, expect, it } from "vitest";
import {
  addFixed, applyAnswer, errorRate, fixedPairs, fsrsSchedule, graduated, mastered, MAX_RETRIES, newReviewState, PAIR_FIXED_STREAK, priority, reconcileTargets, RETRY_AFTER, retrievability,
  reviewAnswer, reviewDealt, reviewPick, reviewQueue, weaknessAnswer, weaknessPick,
} from "../src/training/core";
import type { Answer, Card, LabelInfo, ReviewState, Target } from "../src/training/core";

const DAY = 86_400_000;
const T0 = new Date("2026-12-01T09:00:00").getTime();
let ids = 0;
const newId = () => `card-${ids++}`;
const answer = (correct: boolean, at: number, over: Partial<Answer> = {}): Answer => ({ familyId: "jacks_or_better", label: "4 to a flush", correct, evLossPerCoin: 0.3, at, ...over });

describe("FSRS", () => {
  it("schedules a new card by its first answer, with a 90% recall interval equal to the stability", () => {
    const good = fsrsSchedule(null, 3, T0);
    expect(good.stability).toBeCloseTo(3.7145, 9);
    expect(good.dueAt).toBe(T0 + 4 * DAY);
    const again = fsrsSchedule(null, 1, T0);
    expect(again.dueAt).toBe(T0 + 10 * 60_000);
    expect(again.difficulty).toBeGreaterThan(good.difficulty);
    expect(retrievability(good.stability, good.stability)).toBeCloseTo(0.9, 9);
  });
  it("grows the interval after each on-time right answer and shrinks it after a lapse", () => {
    let state = { ...fsrsSchedule(null, 3, T0), lastReviewedAt: T0 };
    const intervals: number[] = [];
    for (let review = 0; review < 4; review++) {
      const at = state.dueAt;
      state = { ...fsrsSchedule(state, 3, at), lastReviewedAt: at };
      intervals.push(Math.round((state.dueAt - at) / DAY));
    }
    expect(intervals.every((interval, index) => index === 0 || interval > intervals[index - 1])).toBe(true);
    const lapse = fsrsSchedule(state, 1, state.dueAt);
    expect(lapse.stability).toBeLessThan(state.stability);
    expect(lapse.dueAt - state.dueAt).toBe(10 * 60_000);
  });
});

describe("cards", () => {
  it("count every answer; only due cards or mistakes change the schedule", () => {
    const card = applyAnswer(undefined, answer(true, T0), newId);
    expect([card.alpha, card.beta, card.reps, card.dueAt]).toEqual([2, 1, 1, T0 + 4 * DAY]);
    // Right again an hour later, before it's due: counts only.
    const early = applyAnswer(card, answer(true, T0 + 3_600_000), newId);
    expect([early.alpha, early.reps, early.dueAt]).toEqual([3, 1, card.dueAt]);
    // Wrong before it's due: a lapse, back in 10 minutes.
    const lapse = applyAnswer(early, answer(false, T0 + 7_200_000), newId);
    expect([lapse.beta, lapse.reps, lapse.lapses, lapse.dueAt]).toEqual([2, 2, 1, T0 + 7_200_000 + 600_000]);
    expect(lapse.evLostTotal).toBeCloseTo(0.3, 9);
    // Right when due: a scheduled review.
    const review = applyAnswer(lapse, answer(true, lapse.dueAt), newId);
    expect(review.reps).toBe(3);
    expect(review.dueAt).toBeGreaterThan(lapse.dueAt + DAY - 1);
  });
  it("rank by cost (mistake rate × EV lost per mistake) and graduate at under 2% mistakes over 30+ hands", () => {
    const cheap = { alpha: 9, beta: 3, evLostTotal: 0.1 } as Card;
    const costly = { alpha: 9, beta: 3, evLostTotal: 2 } as Card;
    expect(priority(costly)).toBeGreaterThan(priority(cheap));
    expect(priority({ alpha: 20, beta: 1, evLostTotal: 0 } as Card)).toBe(0);
    expect(errorRate({ alpha: 1, beta: 1 })).toBe(0.5);
    expect(graduated({ alpha: 50, beta: 1 } as Card)).toBe(true); // 49 right: 1/51 ≈ 1.96%
    expect(graduated({ alpha: 30, beta: 1 } as Card)).toBe(false); // 29 hands
    expect(graduated({ alpha: 60, beta: 3 } as Card)).toBe(false); // 2 mistakes in 61: 4.8%
    // Mastered: graduated, and no mistake on that best hold still to fix.
    const card = { label: "LP", alpha: 500, beta: 8 };
    expect([mastered(card, new Set()), mastered(card, new Set(["HP"])), mastered(card, new Set(["LP"])), mastered({ ...card, alpha: 20 }, new Set())]).toEqual([true, true, false, false]);
  });
});

describe("today's review", () => {
  const card = (label: string, dueAt: number, over: Partial<Card> = {}): Card => ({
    id: label, updatedAt: 0, deletedAt: null, familyId: "jacks_or_better", label, alpha: 5, beta: 2, lastSeenAt: 0,
    fsrsStability: 3, fsrsDifficulty: 5, dueAt, evLostTotal: 0.1, reps: 1, lapses: 0, lastReviewedAt: T0 - 5 * DAY, ...over,
  });
  const info = (label: string, frequency: number, meanGap: number): LabelInfo => ({ label, frequency, meanGap });
  it("counts due cards most costly first for one game, those due later today and this week, and holds rarely seen", () => {
    const cards = [
      card("cheap", T0 - DAY), card("costly", T0 - 1000, { evLostTotal: 3 }), card("later today", T0 + 3_600_000),
      card("tomorrow", T0 + DAY), card("next month", T0 + 30 * DAY), card("other game", T0 - DAY, { familyId: "deuces_wild" }),
      card("once", T0 + 2 * DAY, { alpha: 2, beta: 1 }),
    ];
    const queue = reviewQueue(cards, "jacks_or_better", T0, {}, [info("cheap", 0.1, 0.1), info("once", 0.01, 1), info("never", 0.001, 2)]);
    expect(queue.due.map(item => item.label)).toEqual(["costly", "cheap"]);
    expect([queue.dueToday, queue.comingDue, queue.rarelySeen]).toEqual([3, 2, 2]); // rarely seen: "once" (1 hand), "never"
  });
  it("leaves out cards the table can't deal and cards hidden by an open quiet session", () => {
    const cards = [card("here", T0 - DAY), card("other table", T0 - DAY, { evLostTotal: 3 }), card("quiet", T0 - DAY, { evLostTotal: 2 })];
    const scope = { available: new Set(["here", "quiet"]), hidden: new Set(["quiet"]) };
    const queue = reviewQueue(cards, "jacks_or_better", T0, scope, [info("here", 0.5, 1), info("quiet", 0.1, 1)]);
    expect([queue.due.map(item => item.label), queue.dueToday, queue.rarelySeen]).toEqual([["here"], 1, 0]);
    expect(reviewQueue(cards, "jacks_or_better", T0).due).toHaveLength(3);
  });

  describe("a review session's hands", () => {
    const catalog = [info("due-a", 0.1, 0.5), info("due-b", 0.1, 0.5), info("soon", 0.1, 0.5), info("later", 0.1, 0.5), info("never", 0.01, 1), info("never-cheap", 0.01, 0.01)];
    const cards = [
      card("due-a", T0 - DAY, { evLostTotal: 3 }), card("due-b", T0 - DAY), card("soon", T0 + DAY, { alpha: 20 }), card("later", T0 + 9 * DAY, { alpha: 20 }),
    ];
    /** Plays a session: deals by `reviewPick`, answers with `correct(pick, hand)`, and lists what was dealt. */
    function play(state: ReviewState, correct: (label: string | null, hand: number) => boolean, random: () => number) {
      const dealt: string[] = [];
      for (let hand = 0; hand < 100; hand++) {
        const pick = reviewPick(state, cards, catalog, T0, random);
        if (!pick) break;
        state = reviewDealt(state, pick);
        dealt.push(`${pick.reason}:${pick.label ?? "-"}`);
        state = reviewAnswer(state, pick.label ?? "anything", correct(pick.label, hand));
      }
      return { state, dealt };
    }
    it("deals the due cards first, costliest first, then fills to its length with coming-due, rarely seen and ordinary hands", () => {
      const { state, dealt } = play(newReviewState(8), () => true, () => 0.3);
      expect(dealt.slice(0, 2)).toEqual(["due:due-a", "due:due-b"]);
      expect(dealt).toHaveLength(8);
      expect(state).toMatchObject({ answered: 8, dueReviewed: 2, mistakes: 0, pending: null });
      // With 0.3 (not ordinary; ahead preferred): the cards coming due soonest, then rarely seen holds once those run out.
      expect(dealt.slice(2, 4)).toEqual(["ahead:soon", "ahead:later"]);
      expect(dealt.slice(4)).toContain("rare:never");
      // Nothing is dealt twice for itself; after that, ordinary hands.
      expect(dealt.slice(4).filter(item => item !== "ordinary:-").sort()).toEqual(["rare:never", "rare:never-cheap"]);
    });
    it("weights rarely seen holds by what a mistake costs, and deals ordinary hands as their share", () => {
      const counts: Record<string, number> = {};
      let seed = 3;
      const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (let run = 0; run < 2000; run++) {
        const state = reviewDealt(reviewDealt(newReviewState(10), { label: "due-a", reason: "due", tries: 0 }), { label: "due-b", reason: "due", tries: 0 });
        const pick = reviewPick({ ...state, dealt: [...state.dealt, "soon", "later"], pending: null }, cards, catalog, T0, random)!;
        counts[`${pick.reason}:${pick.label}`] = (counts[`${pick.reason}:${pick.label}`] ?? 0) + 1;
      }
      expect(counts["ordinary:null"] / 2000).toBeCloseTo(0.15, 1);
      expect(counts["rare:never"]).toBeGreaterThan(counts["rare:never-cheap"] * 20); // 1 vs 0.01 per coin, same frequency
    });
    it("brings a miss back a few hands later, up to twice, then leaves it to its card's schedule", () => {
      const { state, dealt } = play(newReviewState(12), label => label !== "due-a", () => 0.99);
      const at = dealt.map((item, index) => [item, index] as const).filter(([item]) => item.endsWith(":due-a")).map(([item, index]) => `${item}@${index}`);
      expect(at).toEqual([`due:due-a@0`, `retry:due-a@${1 + RETRY_AFTER - 1 + 1}`, `retry:due-a@${2 + 2 * RETRY_AFTER}`].slice(0, MAX_RETRIES + 1));
      expect(state.mistakes).toBe(MAX_RETRIES + 1);
      expect(state.missed).toEqual([]);
      // A retry answered right isn't dealt again.
      const fixed = play(newReviewState(12), (label, hand) => label !== "due-a" || hand > 0, () => 0.99);
      expect(fixed.dealt.filter(item => item.endsWith(":due-a"))).toEqual(["due:due-a", "retry:due-a"]);
      // A miss on an ordinary hand comes back too, by its best hold.
      const ordinary = reviewAnswer(reviewDealt(newReviewState(10), { label: null, reason: "ordinary", tries: 0 }), "4 to a flush", false);
      expect(ordinary.missed).toEqual([{ label: "4 to a flush", at: 1, tries: 1 }]);
    });
    it("ends after its length, and another round goes on where it left off", () => {
      const { state } = play(newReviewState(5), () => true, () => 0.3);
      expect(reviewPick(state, cards, catalog, T0, () => 0.3)).toBeNull();
      expect(reviewPick({ ...state, length: 10 }, cards, catalog, T0, () => 0.3)).not.toBeNull();
    });
  });
});

describe("Weakness Trainer", () => {
  const targets: Target[] = [{ bestLabel: "A", chosenLabel: "a", weight: 3, streak: 0 }, { bestLabel: "B", chosenLabel: "b", weight: 1, streak: 0 }];
  const due = { label: "R" } as Card;
  it("is 70% weakness pairs by weight, 10% due reviews, 20% any hand", () => {
    let seed = 1;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const counts: Record<string, number> = {};
    for (let index = 0; index < 20_000; index++) {
      const pick = weaknessPick(targets, due, random);
      const key = pick.reason === "weakness" ? pick.labels![0] : pick.reason;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    expect(counts.A / 20_000).toBeCloseTo(0.525, 1);
    expect(counts.B / 20_000).toBeCloseTo(0.175, 1);
    expect(counts.review / 20_000).toBeCloseTo(0.1, 1);
    expect(counts.random / 20_000).toBeCloseTo(0.2, 1);
    expect(weaknessPick(targets, due, () => 0.1)).toMatchObject({ pairs: [{ correct: "A", confusedWith: "a" }], target: 0 });
  });
  it("falls back to reviews and real hands when there's nothing to target", () => {
    expect(weaknessPick([], due, () => 0.75).reason).toBe("review");
    expect(weaknessPick([], null, () => 0.75).reason).toBe("random");
    expect(weaknessPick(targets, null, () => 0.75).reason).toBe("random");
  });
  it("counts a pair's run of right answers, resets it on a mistake, and drops the pair once it's fixed", () => {
    let list = targets;
    for (let index = 0; index < PAIR_FIXED_STREAK - 1; index++) list = weaknessAnswer(list, [0], true).targets;
    expect(list[0].streak).toBe(PAIR_FIXED_STREAK - 1);
    expect(weaknessAnswer(list, [0], false).targets[0].streak).toBe(0);
    const done = weaknessAnswer(list, [0], true);
    expect(done.targets.map(target => target.bestLabel)).toEqual(["B"]);
    expect(done.fixed).toMatchObject([{ bestLabel: "A", chosenLabel: "a", streak: PAIR_FIXED_STREAK }]);
    expect(weaknessAnswer(list, [7], true)).toEqual({ targets: list, fixed: [] });
    expect(weaknessAnswer(list, [], false)).toEqual({ targets: list, fixed: [] });
  });
  it("follows history's runs: a fixed pair leaves as fixed, and one the table never deals just leaves", () => {
    const three = [...targets, { bestLabel: "C", chosenLabel: "c", weight: 1, streak: 9 }, { bestLabel: "D", chosenLabel: "d", weight: 1, streak: 2 }];
    const { targets: left, fixed } = reconcileTargets(three, [4, PAIR_FIXED_STREAK, null, undefined]);
    expect(left.map(target => [target.bestLabel, target.streak])).toEqual([["A", 4], ["D", 2]]);
    expect(fixed.map(target => target.bestLabel)).toEqual(["B"]);
  });
  it("updates every pair a hand belongs to at once", () => {
    const both = weaknessAnswer(targets.map(target => ({ ...target, streak: 4 })), [0, 1], false).targets;
    expect(both.map(target => target.streak)).toEqual([0, 0]);
    const ready = targets.map(target => ({ ...target, streak: PAIR_FIXED_STREAK - 1 }));
    expect(weaknessAnswer(ready, [0, 1], true)).toMatchObject({ targets: [], fixed: [{ bestLabel: "A" }, { bestLabel: "B" }] });
  });
  it("keeps one fixed entry per pair, even when a pair comes back and is fixed again (PR #25 review)", () => {
    const fix = (best: string, chosen: string, weight = 1): Target => ({ bestLabel: best, chosenLabel: chosen, weight, streak: PAIR_FIXED_STREAK });
    let fixed = addFixed([], [fix("A", "a")]);
    fixed = addFixed(fixed, [fix("B", "b")]);
    // A comes back after a mistake and is fixed again: still one A, now the latest; same best hold, other mistake stays apart.
    fixed = addFixed(fixed, [fix("A", "a", 5)]);
    expect(fixed.map(target => [target.bestLabel, target.chosenLabel, target.weight])).toEqual([["B", "b", 1], ["A", "a", 5]]);
    expect(addFixed(fixed, [fix("A", "x")]).map(target => target.chosenLabel)).toEqual(["b", "a", "x"]);
    // A list saved with repeats reads as distinct pairs; at most 50 are kept.
    expect(addFixed([fix("A", "a"), fix("B", "b"), fix("A", "a")]).map(target => target.bestLabel)).toEqual(["B", "A"]);
    expect(addFixed([], Array.from({ length: 60 }, (_, index) => fix(`P${index}`, "p")))).toHaveLength(50);
    // A pair back on the list isn't shown as fixed until it's fixed again.
    expect(fixedPairs({ targets: [{ ...fix("A", "a"), streak: 3 }], fixed: [fix("A", "a"), fix("B", "b"), fix("A", "a")] }).map(target => target.bestLabel)).toEqual(["B"]);
  });
});
