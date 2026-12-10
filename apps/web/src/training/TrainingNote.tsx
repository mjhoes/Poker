import { useState } from "react";
import type { Session } from "@perfect-draw/shared";
import { Button } from "../components/ui";
import type { Run } from "../hooks/useActionRunner";
import { gradeLabel } from "../table/Feedback";
import { trainingService } from "../services/training";
import { betForNextDeal } from "../services/bet";
import { useFamily, useReview, useTrainingTable } from "./useTraining";
import { PAIR_FIXED_STREAK, TARGETS_REFRESH_HANDS } from "./core";
import { LadderNote, SwitcherNote } from "./RoundB";

const number = (value: number, digits = 0) => value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });

const REASONS = {
  due: "A card that's due.",
  retry: "One you missed a few hands ago, again.",
  ahead: "A card coming due soon, a little early. Its schedule only changes if you miss it.",
  rare: "A hold you've rarely been dealt.",
  ordinary: "An ordinary hand, so you spot holds among normal deals.",
} as const;

function WhyThisHand({ reason }: { reason: string }) {
  const [open, setOpen] = useState(false);
  return <div className="why-this-hand">
    <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Hide why" : "Why this hand?"}</button>
    {open && <span role="note">{reason}</span>}
  </div>;
}

/**
 * What a training session is practicing. A review shows where it is (hand n of N), why this hand was dealt only when asked
 * ("Why this hand?": the reason hints at the hand; never which hold is best) and, once its hands are done, a summary with Another round. The
 * Weakness Trainer shows its pairs with their runs of right answers, and the pairs fixed this session.
 */
export function TrainingNote({ session, busy, run }: { session: Session; busy: boolean; run: Run }) {
  const training = session.training;
  const familyId = useFamily(session.machineSnapshot.paytableId);
  const table = useTrainingTable(training?.kind === "review" ? session.machineSnapshot.paytableId : undefined, betForNextDeal(session));
  const review = useReview(table?.table ?? null);
  if (!training) return null;
  const queue = review?.queue;
  const label = (value: string) => gradeLabel(value, familyId ?? "");
  const state = training.review;
  // Due cards this session hasn't dealt yet. A due card in play still counts until it's answered: the count dropping
  // on the deal would say why the hand was dealt.
  const inPlay = state?.pending?.reason === "due" ? state.pending.label : null;
  const dueLeft = queue ? queue.due.filter(card => card.label === inPlay || !state?.dealt.includes(card.label)).length : null;
  return <section className="focused-drill-note training-note" aria-label="Training plan">
    {training.kind === "ladder" ? <LadderNote session={session} />
    : training.kind === "switcher" ? <SwitcherNote session={session} />
    : training.kind === "review" ? <>
      <p className="eyebrow">TODAY'S REVIEW</p>
      {state && state.answered >= state.length && !state.pending ? <>
        <h2>Review done: {number(state.answered)} hands</h2>
        <span>{number(state.dueReviewed)} due {state.dueReviewed === 1 ? "card" : "cards"} reviewed, {number(state.mistakes)} {state.mistakes === 1 ? "miss" : "misses"}.
          {dueLeft ? ` ${number(dueLeft)} more ${dueLeft === 1 ? "is" : "are"} due.` : ""} </span>
        {session.status !== "closed" && queue && <Button variant="gold" size="sm" icon="play" disabled={busy} onClick={() => void run(() => trainingService.anotherRound(session.id))}>Another round ({number(queue.length)} hands)</Button>}
      </> : <>
        <h2>Hand {number(Math.min((state?.answered ?? 0) + 1, state?.length ?? queue?.length ?? 1))} of {number(state?.length ?? queue?.length ?? 0)}</h2>
        <span>{state?.pending ? "" : "Due cards first, then cards coming due and holds you've rarely had. "}
          {dueLeft !== null ? `${dueLeft ? `${number(dueLeft)} due ${dueLeft === 1 ? "card" : "cards"} left` : "No due cards left"}${state?.mistakes ? `, ${number(state.mistakes)} missed so far` : ""}.` : ""}</span>
        {/* Why this hand was dealt, only on request: it hints at the hand's nature. Hidden again on each deal. */}
        {state?.pending && <WhyThisHand key={session.state.handId ?? state.answered} reason={REASONS[state.pending.reason]} />}
      </>}
    </> : training.kind === "weakness" ? <>
      <p className="eyebrow">WEAKNESS TRAINER</p>
      <h2>{training.targets?.length ? "Your costliest mistakes" : "Reviews and ordinary hands"}</h2>
      {training.targets?.length ? <span>{training.targets.map(target => `${label(target.bestLabel)} (not ${label(target.chosenLabel)}): ${target.streak} of ${PAIR_FIXED_STREAK} in a row`).join(" · ")}</span>
        : <span>No costly mistakes left on this table, so hands are due reviews and ordinary deals. The list is re-read every {TARGETS_REFRESH_HANDS} hands.</span>}
      {!!training.fixed?.length && <span className="training-fixed">Fixed this session: {training.fixed.map(target => `${label(target.bestLabel)} over ${label(target.chosenLabel)}`).join(" · ")}</span>}
    </> : <>
      <p className="eyebrow">CLOSE CALLS</p>
      <h2>Best two holds within {number(training.closeCallPerCoin ?? 0.1, 2)} credits per coin</h2>
      <span>The feedback shows how close each one was.</span>
    </>}
  </section>;
}
