# Today's review and the Weakness Trainer

Status: **built**. This replaces Today's review in `15-ADAPTIVE-TRAINING-PLAN.md` (A2) and changes the Weakness Trainer
(A3): what it targets, when a target leaves, and its mix.

## Why it changed

Today's review used to deal only the cards that were due, one hand each, under a daily cap of 50. On a first try that
was often a single hand. A card is a hold type (9/6 Jacks or Better has 99), a right answer sends it away for 4 days
or more, and cards exist only for holds you've played. A simulation on 9/6 Jacks or Better found:
- **200 hands a day:** 1–25 cards due a day.
- **500 hands a day:** 6–32 cards due a day.

So the cap was almost never reached, and the review was too short to be worth starting. A missed hand ended the
session, since it came back only after 10 minutes. Hold types you'd never been dealt never came up at all.

The Weakness Trainer had other problems:
- its targets were chosen at the start and never changed;
- a target left only when its whole hold type was mastered (30+ hands, in any context);
- 20% of its hands were due cards, the review's job.

## The two trainers, side by side

| | Today's review | Weakness Trainer |
|---|---|---|
| **Job** | Keep every hold you've played fresh (retention and coverage) | Fix the particular mistakes that cost you most |
| **Unit** | A card: one hold type (`categoryMastery`), on its own FSRS schedule | A confusion pair: the right hold and the hold you chose instead |
| **Picks hands by** | The schedule: due first, then coming due, then rarely seen | Your costliest pairs on this table (Statistics, recency-weighted) |
| **Hands dealt** | Due → misses again → coming due / rarely seen / ordinary | 70% a pair's hands (where the wrong hold can be made, at a cost), 10% due cards, 20% ordinary hands |
| **Length** | Set (default 50, 10–200), then "Another round" | Open-ended |
| **Something leaves when** | It's answered right (FSRS spaces it out: days, then weeks) | A pair: 10 of its hands right in a row |
| **When to use** | Once a day | After the review, as long as you like |

The overlap is deliberate but small. The review doesn't aim at weaknesses: it never fills with "your weakest holds",
because that would make it a second, worse Weakness Trainer. The Weakness Trainer keeps a small share of due cards (10%)
so a long session still keeps them moving.

## Today's review (`training/core.ts`: `reviewPick`, `reviewDealt`, `reviewAnswer`)

- **A session** is a Rapid Drill session with `training = { kind: "review", review: ReviewState }`. Its length is
  `profile.prefs.reviewLength` (default 50, 10–200). When a session runs out, **Another round**
  (`trainingService.anotherRound`) adds that many again.
- **Each hand, in order:**
  1. **A miss from this session**, `RETRY_AFTER` (3) hands after it, at most `MAX_RETRIES` (2) times. After that its
     card is due again in 10 minutes by FSRS. A miss on any hand counts, by that hand's best hold.
  2. **A due card**, costliest first (mistake rate × EV lost per mistake), each once per session.
  3. **Otherwise:**
     - `ORDINARY_SHARE` (15%): an ordinary deal.
     - **The rest, half and half:** the card coming due soonest, or a rarely seen hold. "Rarely seen" means a category
       the table deals with fewer than `RARE_HANDS` (5) hands, picked at random weighted by
       `meanGap × √frequency`: costly when it comes, and not so rare it hardly matters. Each half stands in when the
       other has none.
- **Schedules.** Early hands follow `applyAnswer` like any other hand: a right answer before a card is due only adds to
  its counts, and a miss is a lapse (due in 10 minutes). So filling a session never pushes a schedule back.
  A hold never seen before gets its first card.
- **Strict deals.** Every hand dealt for a category is `strict`: the category or an error, never an unrelated hand.
  Ordinary hands ask for no category.
- **What the table deals.** The worker's `labelCatalog(paytableId, coins)` lists each category that is a best hold on
  the table at its bet. Each entry has its share of deals (`frequency`) and its mean gap between the best and
  second-best hold, per coin (`meanGap`). Only those are reviewed, and categories hidden by an open quiet session are
  left out.
- **Where it shows:** a review in progress has no box above the table. The table's top line reads "6/50 · 2 due"
  (hand n of N and the due hands left; the due part goes once none are left), replacing the hand number. Why this
  hand was dealt (due, a retry, coming due, rarely seen, ordinary) shows only behind the "?" button beside the gear,
  as one line under the top line, closed again on each deal: the reason hints at the hand. A due hand in play still
  counts as left until it's answered, so the count doesn't drop on the deal and give the reason away. It never names
  the best hold before you answer; the old note did, which gave the answer away. At the end a summary box with
  Another round appears above the table.
- **The Train page** shows:
  - the due count;
  - how many are due later today and later this week;
  - how many holds you've had fewer than 5 times;
  - "Start review (N hands)" and "Hands per review".
- **Older data.** `prefs.dailyReviewCap` and `training.keepGoing` are no longer used. They're kept in the schemas so
  older data parses. A review session from before has no `review` state and starts one on its next hand.

## Weakness Trainer (`training/core.ts`: `weaknessPick`, `weaknessAnswer`; `services/training.ts`)

- **Targets** (`trainingService.weaknessTargets`): Statistics' confusion pairs by recency-weighted EV lost (a 14-day
  half-life), at most five. Candidates are read costliest first, 15 runs at a time, until five unfixed pairs are found
  or the list runs out (fixing the costliest pairs brings on the next ones). Left out:
  - pairs you've fixed;
  - pairs the table never deals at this bet;
  - categories answered in an open quiet session: the best hold as saved, its canonical name where a tie gives it
    another, and any pair whose run counts such an answer (a "4 to a Flush" pair also counts the penalty variants).

  How well you do on the whole hand type doesn't matter. It used to: a type under 2% mistakes over 30+ hands was
  dropped, so a rare situation missed 7 times out of 7 disappeared behind the type's easy hands.
- **Mastered** (`mastered` in `training/core.ts`, on Train and on heuristic cards): the type has graduated (under 2%
  mistakes over 30+ hands, `graduated`) **and** has no mistake still to fix.
  - **Still to fix** (`trainingService.mistakes().open`): any costly pair with that best hold whose run is under 10. Any
    graded mistake counts, however small its cost or long ago: the type's own mistake rate counts them all alike, and an
    old one goes once ten of its hands in a row are right. A pair the table never deals doesn't count.
  - **Tied hands:** where two holds tie for best, a card counts the answer under the name it was saved with, which can
    differ from the one Statistics files the pair under (in full-pay Deuces, both pairs of J♣ J♦ 5♥ 5♠ 9♣ is a mistake on
    the high-pair card and a low-pair confusion). Such a pair holds back both types (`savedAs` in the report). Known limit:
    archived answers (over 90 days old) keep only the Statistics name, so an old mistake then holds back only that type.
  - **On one table at one bet,** the chosen machine's (a heuristic card's own). Cards hold a whole game's hands, but runs
    belong to a table and bet, and that's where the Weakness Trainer can fix a pair. Checking a game's other tables would
    mean loading (or, below max bet, computing) each one's analysis, and a mistake on a table you've left could never be
    cleared. A card this table can't deal shows no badge.
  - **Quiet sessions:** Mastered is withheld for every type an open one may have touched, right or wrong alike.
  - **Cost:** one read of Statistics, shared with the targets, when Train opens or an answer lands, never while playing.
    The Heuristics page reads it only when a card's type has graduated. One read runs at a time (`useLatestRead`): answers
    landing meanwhile, from another tab, bring one more. The last result stays on screen until the new one is in.
- **A pair's hands** (`pairHands` in `packages/engine/src/pairs.ts`): the deals that can show the mistake. By the hand's
  canonical analysis the right hold is best, and a hold of the other category is there among the 32 and costs EV (more
  than the 1e-9 tolerance grading uses, so a tied best play is never a mistake). Labels match exactly or by their base.
  - **One rule everywhere:** the hands dealt for a pair (`generateHand`'s `targetPairs`, by real frequency), which pairs
    a dealt hand belongs to (`pairHits`), runs (`pairStreaks`) and what archiving keeps.
  - **Why it changed:** it used to be only the deals where the other hold was the runner-up, or every hand with that best
    hold when no deal had that. Drawing to an inside straight over a low pair is never the runner-up on 9/6 Jacks, so
    any ten low pairs "fixed" it: a simulated player who always made that mistake was told it was fixed at hand 61.
  - **A pair the table never deals** at the bet (the bet changed since the targets were read) has no run: `pairStreaks`
    gives null, it leaves the targets without counting as fixed, and no hand is dealt in its name.
  - **Same name on both sides** (low pair → low pair: a kicker was kept): the same rule, so every low pair counts, because
    a kicker is always there to keep. It's shown as "Low pair, not Low pair + kicker": the name comes from the cards the
    mistakes held (`targets[].extras`), and the pair is still its two labels. Neither says which kicker, so such a pair can
    still be called fixed without meeting the tempting one.
- **A pair's run** (`StatsEngine.pairStreaks`): first answers on this table at this bet (any session, however the hand
  was dealt; never a correction), newest first, on the pair's own hands. Right answers in a row count; any mistake on one
  ends the run. `PAIR_FIXED_STREAK` (10) in a row means fixed.
- **Through history retention:** raw decisions older than 90 days are archived into `dailyAggregates` and deleted
  (`services/retention.ts`). In the same transaction, each pair missed so far (in this batch, or archived before) keeps
  its newest `PAIR_HISTORY_KEEP` (10) archived first answers in `pairHistory` (`{at, ok}`, newest first; `kind:
  "confusion"`). A pair first missed later needs none: that mistake ends its run before a run reaches the archive. So
  archiving never resets a run. `pairHistory` is in backups (a backup from before it existed restores it empty) and the
  IndexedDB schema is version 8.
  - **Older rows** (`kind: "runner_up"`, the default) name only the best hold and the runner-up. They're read
    conservatively: a right answer counts only when every deal with those two labels is one of the pair's hands; a mistake
    also ends the run when only some are, and so does the end of a full row (10 answers), because the older ones it
    dropped may hold a mistake. So a pair fixed long ago under the old rule can come back until it's shown again.
- **In a session:**
  - Each deal records every target the hand belongs to (`training.pendingPairs`, from the worker's `pairHits`: the same
    canonical rule as `pairStreaks`), whether it was dealt for a target, as a due card or as an ordinary hand. Its first
    answer extends each of those runs or resets them (`weaknessAnswer`). `training.pendingTarget` still records which
    target the deal was for.
  - **Runs follow history, across sessions.** A session's saved runs (`targets[].streak`) can go out of date while it's
    paused: history counts first answers from every session. So each deal first brings every target's run up to date
    (`trainingService.currentRuns`, `reconcileTargets`; a pair history shows as fixed leaves then), and each first
    answer starts from its pairs' runs as history has them just before it (`pairStreaks` before the answer's
    transaction), which covers a hand dealt before a pause and answered after. The live state and a re-read from
    history always agree.
  - `pairStreaks` reads newest first and stops once every run is settled (raw decisions by `createdAt`, then the
    archive). A pair's hands can be rare, so a run can reach back through thousands of answers; the worker keeps the runs
    it has read and carries them on with the answers added since. When history changed any other way (a restored backup,
    archiving, a clock set back), it reads it afresh.
  - At 10 the pair leaves the list at once and is kept as fixed (`training.fixed`).
  - `training.fixed` holds each pair once (`addFixed`, keyed by best hold and hold chosen). A pair that comes back after a later mistake shows only on the list, with its new run, until it's fixed again; then its one entry is updated, not repeated (`fixedPairs`).
  - **Where it shows:** in play there's no box above the table. The table's top line reads "Weakness 4 pairs · 2 fixed"
    (`WeaknessTag`: pairs still to fix, pairs fixed this session), in place of the hand number. A list button beside
    the gear opens the pairs on the felt under the top line (`WeaknessStrip`), and they stay open from hand to hand
    until closed. One compact row per pair: short hold names ("Unsuited KJ not Discard all five cards"; the full names
    wherever shortening would make a pair's holds, or two pairs, read the same) and a 10-step run meter with "7/10"
    (read out as "7 of 10 right in a row"). Pairs fixed this session fold into one line: "✓ 2 fixed · …".
  - **In the closed session's report** (`TrainingNote`), the full list: one row per pair, the best hold in bold, "your
    hold: …" under it and its run on the right; pairs fixed this session follow in green with "✓ Fixed".
  - Every `TARGETS_REFRESH_HANDS` (25) hands the targets are re-read (`training.targetsAt`): fixed pairs leave, and
    new costly ones join.
- **Mix:** 70% a target (chosen by weight), 10% a due card, 20% an ordinary hand. The ordinary share went up from 10%,
  so you're still recognizing holds among normal deals rather than learning the pattern of a drill.

## Plumbing

- `trainingService.nextDeal(session, coins, random)` returns a `TrainingDeal`:
  - `target`: what the engine deals;
  - `review`: the pick and the state it came from;
  - `weakness`: the targets as of this deal (re-read, or their runs brought up to date), the target index, pairs
    history showed as fixed, and `refreshedAt` when they were re-read.
- `services/play.ts` records these inside the deal's transaction (`reviewDealt`, `pendingTarget`, `pendingPairs`,
  `targets`), and
  updates them inside the first answer's transaction (`reviewAnswer`, `weaknessAnswer`), alongside the card.

## Tests

- `tests/training-core.test.ts`:
  - the review's order, fill and weighting;
  - misses coming back, retries, and the session's end;
  - the Weakness Trainer's mix and runs.
- `tests/training-services.test.ts`:
  - a whole review session, and an older session without review state;
  - table scope;
  - a pair fixed mid-session and the 25-hand re-read;
  - a miss on a pair's hand dealt as an ordinary hand ends its run, and right answers on such hands count;
  - with the real 9/6 Jacks analysis: a miss in another session ends a paused trainer's run, paused between hands or
    with a hand already dealt, and the live run then fixes the pair at the same answer history does; a pair fixed in
    another session leaves on the next deal;
  - fixed pairs left out of the targets, and reading past 15 fixed pairs to find unfixed ones;
  - Mastered: a situation missed 7 times out of 7 stays a target and withholds it until fixed, also on a tied hand saved
    under another name, and quiet answers never bring it or take it away;
  - an unchanged habit is never fixed over 60 hands, and is once the player learns it.
- `packages/engine/tests/pairs.test.ts`: a pair's hands against grading itself, on four games at different bets, ties included.
- `tests/training-tables.test.ts`: the catalog, pair runs, `pairHits` and deals for a pair on real analyses, a pair no deal
  shows, and runs carried on from the last read.
- `tests/statistics.test.ts`: pair runs kept through retention, in backups, and combined with new answers; older archive rows.
- `e2e/train.spec.ts`: the Train page explainer, a 10-hand review with Another round, runs on the Weakness Trainer, and
  Mastered waiting for an open mistake on Train and Heuristics.
