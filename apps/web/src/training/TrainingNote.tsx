import type { Session } from "@perfect-draw/shared";
import { Button } from "../components/ui";
import { Icon } from "../components/Icons";
import type { Run } from "../hooks/useActionRunner";
import { gradeLabel } from "../table/Feedback";
import { trainingService } from "../services/training";
import { betForNextDeal } from "../services/bet";
import { useFamily, useReview, useTrainingTable } from "./useTraining";
import { PAIR_FIXED_STREAK, TARGETS_REFRESH_HANDS } from "./core";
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

/**
 * What a training session is practicing. A review in progress shows in the table's top line instead (`ReviewTag`); once its
 * hands are done, it gets a summary with Another round here. The
 * Weakness Trainer shows its pairs with their runs of right answers, and the pairs fixed this session.
 */
export function TrainingNote({ session, review, busy, run }: { session: Session; review: ReviewProgress | null; busy: boolean; run: Run }) {
  const training = session.training;
  const familyId = useFamily(session.machineSnapshot.paytableId);
  if (!training) return null;
  // A review in progress lives in the table's top line; only its summary, once done, takes a box.
  if (training.kind === "review" && !review?.done) return null;
  const label = (value: string) => gradeLabel(value, familyId ?? "");
  return <section className="focused-drill-note training-note" aria-label="Training plan">
    {training.kind === "ladder" ? <LadderNote session={session} />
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
      {!!(training.targets?.length || training.fixed?.length) && <ul className="weakness-pairs">
        {training.targets?.map((target, index) => <li key={`t${index}`}>
          <div><strong>{label(target.bestLabel)}</strong><span>your hold: {label(target.chosenLabel)}</span></div>
          <b className="weakness-run" aria-label={`${target.streak} of ${PAIR_FIXED_STREAK} right in a row`}>{target.streak}/{PAIR_FIXED_STREAK}</b>
        </li>)}
        {training.fixed?.map((target, index) => <li key={`f${index}`} className="is-fixed">
          <div><strong>{label(target.bestLabel)}</strong><span>your hold: {label(target.chosenLabel)}</span></div>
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
