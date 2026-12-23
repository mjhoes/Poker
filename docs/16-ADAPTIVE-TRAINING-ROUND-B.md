# Adaptive training, round B: Strategy Ladder and Pay Table Switcher

Status: **built**. Round A (docs/15-ADAPTIVE-TRAINING-PLAN.md) is merged. Both trainers are Rapid Drill sessions
started from the Train page, like round A's.

## Decisions (from the owner)

- One strategy chart: you choose it once (Beginner, Intermediate or Expert), it starts on **Beginner**, and the ladder,
  the Hand Analyzer, the printed strategy and AI explanations all use it. This replaces the first decision (choose the
  chart each time, Expert by default): Beginner has 15 lines (20 for Deuces Wild) and comes close to perfect play on
  most tables. How close depends on the table, so its lines and return are shown beside the choice.

## B1: Strategy Ladder (F4.5)

Learn a strategy chart top-down, one line at a time, then mixed review.

- **Chart.** The machine's pay table, at your strategy chart's tier. Charts are built for max bet, so a ladder session
  always deals
  at 5 coins (the bet is fixed, like a focused drill's). A table's training data is built the first time (a few seconds), and a custom table's charts too (longer).
- **Hands.** For each line, the deals where that line picks the hold *and* the chart's hold is the best play. The
  grade then agrees with the chart, so the ladder never marks a chart-correct hold wrong. A line with no such deal
  can't be practiced and is skipped (shown as "no deal to practice").
- **Climbing.** Step *n* unlocks lines 1…n of the practicable lines. At step 1 every hand is line 1; after that, 60% of
  hands are the newest line and 40% review an earlier line (each equally often, so rare lines get practice), except that
  the first two hands after a lesson, read the first time or again, are always the newest line. Otherwise 4 lessons in 10
  were followed by a hand their rule doesn't fit, which reads as a hand that can't be played. Four
  right in a row on the newest line climbs a step; a mistake there resets the run. Past the last line the ladder is
  mixed review of every line.
- **Lessons.** Each new line is taught before its first hand, on the table: the line in the chart's words, when to play it,
  one example hand with the chart's hold marked, and what it beats ("Line 5, 4 to a Flush, comes before line 6, Low
  pair"). It shows at the start of a ladder and each time a line is unlocked (after that hand's result: "Learn line 2"),
  once; "Show the lesson again" brings it back between hands, and starting over teaches from line 1. A line already in
  progress needs none, and mixed review has none. A lesson isn't a hand: it records no decision and changes no progress.
  A long line opens cut short, always with the example's hold in it; "Show all 6 holds" gives the rest, and "What the
  terms mean" is under the button. A lesson that can't be loaded can be passed over, and isn't counted as read.
- **The example** comes from the engine, never from AI: a deal the ladder can deal for the line, with the closest lower
  line any of its deals has, then the most common such pair of holds. The ladder never deals the example itself.
- **What a hold is worth.** A lesson says "Typically worth 122% of your bet. Usual range: 115% to 128%." under its example. Typical
  is the average over the deals the ladder can deal for the hold (its line picks it and it's a best play); the usual range is
  the middle 80% of them. A hold that never varies is "Always worth 154% of your bet." A line with several holds gives the span
  of their typical values ("48% to 52%"), and "What each hold is worth" has each one's own, because one figure for four of a kind
  and 4 to a Straight Flush would mean nothing. Whole percentages, to be easy to remember; from 1,000% it's bets ("18.7×").
- **The full ladder.** "See the full ladder" opens every line with its values in a dialog, at the newest line, with the learned
  lines marked and, after an answer, that hand's line. It's in the lesson and in the session's note, but not while a hand waits
  for its answer: the chart would answer it, and four in a row would mean less. The Train page's "line by line" chart is the same
  list. Its note says that ranges can overlap between lines: the order says what to hold when a hand has both.
- **What the hand is for** is under its cards: "This hand is for line 3, your new line." while that's certain (step 1, and
  the two hands after a lesson), else "Mixed practice: lines 1 to 3." (a
  line no deal practices is left out: "lines 1 to 45, except 44"). It never names the hold.
- **From one line to the next.** The hand that unlocks a line stays with its result, and the note says "Line 8 learned. Next:
  line 9." Then it's "Learn line 9", the lesson, and "Practice line 9", which deals the line's first hand: the finished hand isn't
  shown again in between. A lesson opened again ends with "Got it" instead and leads back to the hand it covered, so a miss can be
  compared with its rule. The "Optimal" stamp shows once, when a hand is answered, not when its result comes back into view.
- **After a lesson** the page scrolls only as far as it takes to have all five cards in view, also with a phone held sideways.
- **In mixed practice the hand's line stays hidden** until its first answer ("This hand: line 3 (review)"). The newest line is also only
  numbered, not named, while there's a hand on the table: 60% of hands are that line, so its name would answer most of
  them. The number stays, since it's only your place on the chart.
- **Progress** is kept per pay table and chart, in the ladder sessions themselves: a new ladder session continues
  from the one with the newest progress (its own timestamp, not the session's), or starts over when asked.
- **Changing chart** never moves or merges progress. The Train page names any progress on your other charts ("You also
  have progress on the Expert chart: 12 of 52 learned.") with a button that switches back. An open or paused ladder
  keeps the chart it was started with.
- Answers still update review cards (round A), and decisions go to Statistics as usual.

## B2: Pay Table Switcher (F4.6)

The same hand on two or three pay tables of the same game, one after another: learn which plays change.

- **Tables.** The machine's table plus one or two others of the same game (built-in or yours), all at the machine's
  bet (fixed for the session: a different bet could change the best hold on its own). The Train page shows how often
  the best hold differs between them: a deal differs when no hold is optimal on both tables, ties included. A custom
  table an open Switcher compares can't be deleted until the session closes.
- **Rounds.** Each round deals one hand on the machine's table, then the same cards on each other table in turn. 75% of
  rounds use a hand whose best hold differs on at least one of the tables; 25% use any hand, so the answer isn't
  always "it changes". The machine screen shows the pay table of the hand in play.
- After the round's last table, the session panel compares the tables: each one's best hold and your answer.
- Each answer is a normal decision on that table (statistics, review cards).

## How it's built

- Engine: `chartLineIndex(list)` (`packages/engine/src/ladder.ts`) maps every deal to the chart line that picks its hold,
  mirroring the chart scorer, and lists each line's deals where that hold is a best play. `generateHand({ onlyIds })`
  deals from such a list.
  `chartLineExample(list, index, line)` picks a lesson's example with the same pick, and `ladderHand` deals a line's
  hand, leaving that example out.
  `chartLineValues(list, index)` gives each hold's typical value, usual range and whether it never varies, in credits at the
  chart's bet.
- Worker: `ladderChart(paytableId, tier)` (with those values); `ladderExample(paytableId, tier, line)`; `switcherDiffer(paytableId, others, coins)`; `prepareRound` targets
  `ladder: { tier, line }`, `switcher: { others, differ }` and `hand` (the same cards on another table, `paytableId`).
- Sessions: `training.ladder = { tier, lines, step, streak, pending, answered, taught, fresh }` (`answered`: the last answered
  hand's line, and whether it was new; `taught`: the highest step whose lesson was read; `fresh`: hands still sure to be the newest line's) and `training.switcher = { tables, round }`;
  `state.handPaytableId` is the table of a Switcher round's later hands (decisions record it). The ladder's bet is
  fixed at 5 coins (`fixedBet`). Pure rules in `apps/web/src/training/plans.ts`.

## Out of scope

Heuristic cards (F6), recency decay inside the mastery counts, ladder for Reference/Perfect charts.
