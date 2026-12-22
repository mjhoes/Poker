import type { Session } from "@perfect-draw/shared";
import { Button } from "../components/ui";
import { Icon } from "../components/Icons";
import type { Run } from "../hooks/useActionRunner";
import { pairNames, shortHoldName } from "../table/hold-names";
import type { NamedPair } from "../table/hold-names";
import { trainingService } from "../services/training";
import { betForNextDeal } from "../services/bet";
import { useFamily, useReview, useTrainingTable } from "./useTraining";
import { fixedPairs, PAIR_FIXED_STREAK, TARGETS_REFRESH_HANDS } from "./core";
import type { LessonControl } from "./LadderLesson";
import { LadderNote, SwitcherNote } from "./RoundB";

const number = (value: number, digits = 0) => value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });

const REASONS = {
  due: "A hand that's due for review.",
  retry: "One you missed a few hands ago, again.",
  ahead: "A hand coming due soon, a little early. Its schedule only changes if you miss it.",
  rare: "A hold you've rarely been dealt.",
  ordinary: "An ordinary hand, so you spot holds among normal deals.",
} as const;

export type ReviewProgress = NonNullable<ReturnType<typeof useReviewProgress>>;

/**
 * Where a review session stands, for the table's top line: hand n of N, due hands not yet dealt, and why the hand in play
 * was dealt (shown only when asked: it hints at the hand; never which hold is best).
 */
export function useReviewProgress(session: Session | undefined) {
  const isReview = session?.training?.kind === "review";
  const table = useTrainingTable(isReview ? session!.machineSnapshot.paytableId : undefined, isReview ? betForNextDeal(session!) : undefined);
  const review = useReview(table?.table ?? null);
  if (!session || !isReview) return null;
  const state = session.training!.review;
  const queue = review?.queue;
  // Due hands this session hasn't dealt yet. A due hand in play still counts until it's answered: the count dropping
  // on the deal would say why the hand was dealt.
  const inPlay = state?.pending?.reason === "due" ? state.pending.label : null;
  const dueLeft = queue ? queue.due.filter(card => card.label === inPlay || !state?.dealt.includes(card.label)).length : null;
  const length = state?.length ?? queue?.length ?? 0;
  return {
    length, place: Math.min((state?.answered ?? 0) + 1, length || 1), dueLeft,
    reason: state?.pending ? REASONS[state.pending.reason] : null,
    done: !!state && state.answered >= state.length && !state.pending,
    answered: state?.answered ?? 0, dueReviewed: state?.dueReviewed ?? 0, mistakes: state?.mistakes ?? 0, nextLength: queue?.length ?? null,
  };
}

/** The review's place and due hands left, in the table's top line: "6/50 · 2 due". */
export function ReviewTag({ review }: { review: ReviewProgress }) {
  const due = review.dueLeft ? `${number(review.dueLeft)} due` : "";
  return <span className="review-tag" aria-label={`Hand ${number(review.done ? review.length : review.place)} of ${number(review.length)}${review.dueLeft ? `, ${number(review.dueLeft)} due ${review.dueLeft === 1 ? "hand" : "hands"} left` : ""}`}>
    <span aria-hidden="true">{number(review.done ? review.length : review.place)}/{number(review.length)}</span>
    {due && <span className="review-tag-due" aria-hidden="true">{due}</span>}
  </span>;
}

/** "?" in the top line: why this hand was dealt, on request only. */
export function WhyButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return <button type="button" className={`why-button ${open ? "is-open" : ""}`} aria-expanded={open} aria-controls="why-this-hand"
    aria-label={open ? "Hide why this hand was dealt" : "Why this hand?"} title="Why this hand?" onClick={onToggle}>?</button>;
}

/** The answer to "?", one line under the top line; closed on each new deal. */
export function WhyThisHand({ reason, onClose }: { reason: string; onClose: () => void }) {
  return <p className="why-this-hand" id="why-this-hand" role="note">
    <b>Why this hand</b><span>{reason}</span>
    <button type="button" className="why-this-hand-close" aria-label="Hide why" onClick={onClose}><Icon name="x" size={14} /></button>
  </p>;
}

type Training = NonNullable<Session["training"]>;
const plural = (count: number, noun: string) => `${number(count)} ${noun}${count === 1 ? "" : "s"}`;

/** The Weakness Trainer in the table's top line: "4 pairs · 2 fixed" (pairs still to fix, pairs fixed this session). */
export function WeaknessTag({ training }: { training: Training }) {
  const pairs = training.targets?.length ?? 0, fixed = fixedPairs(training).length;
  return <span className="review-tag weakness-tag" aria-label={`${plural(pairs, "pair")} to fix${fixed ? `, ${number(fixed)} fixed this session` : ""}`}>
    <span aria-hidden="true">{plural(pairs, "pair")}</span>
    {!!fixed && <span className="weakness-tag-fixed" aria-hidden="true">{number(fixed)} fixed</span>}
  </span>;
}

/** The list button beside the gear: opens the Weakness Trainer's pairs on the felt. */
export function WeaknessButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return <button type="button" className={`why-button ${open ? "is-open" : ""}`} aria-expanded={open} aria-controls="weakness-strip"
    aria-label={open ? "Hide your costliest mistakes" : "Your costliest mistakes"} title="Your costliest mistakes" onClick={onToggle}><Icon name="list" size={14} /></button>;
}

/**
 * Short names for each pair ("Unsuited KJ not Discard all five cards"), or the full ones where shortening would make a
 * pair's two holds, or two pairs, read the same (the chart's refinements are what tell them apart).
 */
function shortPairNames(pairs: readonly NamedPair[], familyId: string) {
  const short = pairs.map(pair => pairNames(pair, familyId, shortHoldName));
  const key = (names: { best: string; chosen: string }) => `${names.best}\n${names.chosen}`;
  const counts = new Map<string, number>();
  for (const names of short) counts.set(key(names), (counts.get(key(names)) ?? 0) + 1);
  return short.map((names, index) => names.best === names.chosen || counts.get(key(names))! > 1 ? pairNames(pairs[index], familyId) : names);
}

/** A pair's run of right answers: ten steps and "7/10". */
function RunMeter({ streak }: { streak: number }) {
  return <span className="run-meter" role="img" aria-label={`${streak} of ${PAIR_FIXED_STREAK} right in a row`}>
    <span className="run-meter-steps" aria-hidden="true">{Array.from({ length: PAIR_FIXED_STREAK }, (_, index) => <i key={index} className={index < streak ? "is-on" : ""} />)}</span>
    <em aria-hidden="true">{streak}/{PAIR_FIXED_STREAK}</em>
  </span>;
}

/** The Weakness Trainer's pairs on the felt, under the top line: one compact row each; pairs fixed this session on one line. */
export function WeaknessStrip({ session, onClose }: { session: Session; onClose: () => void }) {
  const familyId = useFamily(session.machineSnapshot.paytableId) ?? "";
  const training = session.training!;
  const targets = training.targets ?? [], fixed = fixedPairs(training);
  return <section className="weakness-strip" id="weakness-strip" aria-label="Your costliest mistakes">
    <div className="weakness-strip-head"><b>Your costliest mistakes</b><span>right in a row, of {PAIR_FIXED_STREAK}</span>
      <button type="button" className="why-this-hand-close" aria-label="Hide your costliest mistakes" onClick={onClose}><Icon name="x" size={14} /></button></div>
    {targets.length || fixed.length ? <ul className="weakness-rows">
      {shortPairNames(targets, familyId).map((names, index) => {
        const target = targets[index], full = pairNames(target, familyId);
        return <li key={index} title={`${full.best}, not ${full.chosen}`}>
          <span className="weakness-row-names"><strong>{names.best}</strong> <span>not {names.chosen}</span></span>
          <RunMeter streak={target.streak} />
        </li>;
      })}
      {!!fixed.length && <li className="is-fixed"><span className="weakness-row-names"><Icon name="check" size={13} /><strong>{number(fixed.length)} fixed</strong>{" "}
        <span>· {[...new Set(shortPairNames(fixed, familyId).map(names => names.best))].join(", ")}</span></span></li>}
    </ul> : <p>No costly mistakes left on this table, so hands are due reviews and ordinary deals. The list is re-read every {TARGETS_REFRESH_HANDS} hands.</p>}
  </section>;
}

/**
 * What a training session is practicing. A review in progress shows in the table's top line instead (`ReviewTag`); once its
 * hands are done, it gets a summary with Another round here. A Weakness Trainer in play is in the top line too
 * (`WeaknessTag`, `WeaknessStrip`); its closed report lists its pairs with their runs, and the pairs fixed this session.
 */
export function TrainingNote({ session, review, lesson, busy, run }: { session: Session; review: ReviewProgress | null; lesson?: LessonControl; busy: boolean; run: Run }) {
  const training = session.training;
  const familyId = useFamily(session.machineSnapshot.paytableId);
  if (!training) return null;
  // A review in progress lives in the table's top line; only its summary, once done, takes a box.
  if (training.kind === "review" && !review?.done) return null;
  // A Strategy Ladder's lesson says where you are itself, and needs the room on a phone.
  if (lesson?.open) return null;
  // So does a Weakness Trainer in play (its pairs behind the list button); its closed report keeps the full list.
  if (training.kind === "weakness" && session.status !== "closed") return null;
  const names = (pair: NamedPair) => { const { best, chosen } = pairNames(pair, familyId ?? ""); return <div><strong>{best}</strong><span>your hold: {chosen}</span></div>; };
  const fixed = fixedPairs(training);
  return <section className="focused-drill-note training-note" aria-label="Training plan">
    {training.kind === "ladder" ? <LadderNote session={session} lesson={session.status === "active" ? lesson : undefined} />
    : training.kind === "switcher" ? <SwitcherNote session={session} />
    : training.kind === "review" ? review?.done ? <>
      <p className="eyebrow">TODAY'S REVIEW</p>
      <h2>Review done: {number(review.answered)} hands</h2>
      <span>{number(review.dueReviewed)} due {review.dueReviewed === 1 ? "hand" : "hands"} reviewed, {number(review.mistakes)} {review.mistakes === 1 ? "miss" : "misses"}.
        {review.dueLeft ? ` ${number(review.dueLeft)} more ${review.dueLeft === 1 ? "is" : "are"} due.` : ""} </span>
      {session.status !== "closed" && review.nextLength !== null && <Button variant="gold" size="sm" icon="play" disabled={busy} onClick={() => void run(() => trainingService.anotherRound(session.id))}>Another round ({number(review.nextLength)} hands)</Button>}
    </> : null
    : training.kind === "weakness" ? <>
      <p className="eyebrow">WEAKNESS TRAINER</p>
      <h2>{training.targets?.length ? "Your costliest mistakes" : "Reviews and ordinary hands"}</h2>
      {training.targets?.length ? <span>Get each one right {PAIR_FIXED_STREAK} times in a row to fix it.</span>
        : <span>No costly mistakes left on this table, so hands are due reviews and ordinary deals. The list is re-read every {TARGETS_REFRESH_HANDS} hands.</span>}
      {/* One pair per row: the best hold, the hold you tend to choose, and its run of right answers (or a check once fixed). */}
      {!!(training.targets?.length || fixed.length) && <ul className="weakness-pairs">
        {training.targets?.map((target, index) => <li key={`t${index}`}>
          {names(target)}
          <b className="weakness-run" aria-label={`${target.streak} of ${PAIR_FIXED_STREAK} right in a row`}>{target.streak}/{PAIR_FIXED_STREAK}</b>
        </li>)}
        {fixed.map((target, index) => <li key={`f${index}`} className="is-fixed">
          {names(target)}
          <b className="weakness-run"><Icon name="check" size={14} />Fixed</b>
        </li>)}
      </ul>}
    </> : <>
      <p className="eyebrow">CLOSE CALLS</p>
      <h2>Best two holds within {number(training.closeCallPerCoin ?? 0.1, 2)} credits per coin</h2>
      <span>The feedback shows how close each one was.</span>
    </>}
  </section>;
}
