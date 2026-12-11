import { describeLabel } from "@perfect-draw/engine";
import type { Session } from "@perfect-draw/shared";
import type React from "react";
import { Button, dollarsFor } from "../components/ui";
import { Icon } from "../components/Icons";
import { CardFace } from "./CardFace";
import { cardName, maskIndexes } from "./cards";
import { HeldCards, HoldOptions, ordinal } from "./HoldOptions";
import { shortHoldName } from "./hold-names";

type Grade = NonNullable<Session["state"]["feedback"]>;

export const gradeLabel = (label: string, familyId: string) => {
  try { return describeLabel(label, familyId as Parameters<typeof describeLabel>[1]); }
  catch { return label; }
};
const familyOf = (session: Session) => session.state.analysis?.familyId ?? "jacks_or_better";
const multiLine = (session: Session) => session.mode === "free_play" && session.machineSnapshot.lines > 1;


/** Five small cards from the original deal with the held ones raised, so a hold reads at a glance. */
export function HoldStrip({ label, description, mask, hand }: { label: string; description: string; mask: number; hand: readonly number[] }) {
  const held = maskIndexes(mask).map(index => cardName(hand[index]));
  return <div className="hold-strip">
    <div className="hold-strip-text"><span>{label}</span><strong>{description}</strong></div>
    <div className="hold-strip-cards" role="img" aria-label={`${label}: ${held.length ? held.join(", ") : "no cards held"}`}>
      {hand.map((card, index) => <span key={`${card}-${index}`} className={`mini-card ${(mask & (1 << index)) ? "is-held" : "is-discarded"}`}><CardFace card={card} variant="compact" /></span>)}
    </div>
  </div>;
}

/** The verdict line on top of every grade: a mark, a heading, one line under it and, after a miss, the cost. */
function Verdict({ tone, title, sub, cost, children }: { tone: "optimal" | "mistake" | "review"; title: string; sub: React.ReactNode; cost?: React.ReactNode; children?: React.ReactNode }) {
  return <div className="verdict">
    <span className="grade-mark" aria-hidden="true"><Icon name={tone === "optimal" ? "check" : tone === "mistake" ? "x" : "warning"} size={15} /></span>
    <div className="verdict-text"><h3>{title}</h3><p>{sub}</p></div>
    {cost && <span className="grade-cost"><span className="grade-cost-label">Cost <span className="visually-hidden">in credits per line</span></span>{cost}</span>}
    {children}
  </div>;
}

/** Opens the holds after an optimal hold, or brings them back after "Hide". */
function ShowHolds({ open, onToggle, id }: { open: boolean; onToggle: () => void; id: string }) {
  return <button type="button" className="details-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
    Compare holds<Icon name="chevron-down" size={15} />
  </button>;
}

/** The ranked holds when open; when closed, a "Compare holds" button on the verdict line brings them back. */
function Holds({ grade, session, open, onToggle, id }: { grade: Grade; session: Session; open: boolean; onToggle: () => void; id: string }) {
  if (!open || session.state.analysis?.hand.length !== 5) return null;
  return <div id={id}><HoldOptions key={session.state.handId ?? "hand"} session={session} grade={grade} onHide={onToggle} /></div>;
}
const canCompare = (session: Session) => session.state.analysis?.hand.length === 5;

const placeOf = (grade: Grade, session: Session) => {
  const results = session.state.analysis?.results ?? [];
  return { place: 1 + results.filter(row => row.ev > grade.chosenEv + 1e-9).length, of: results.length };
};
const bestLine = (grade: Grade, session: Session) => {
  const hand = session.state.analysis?.hand ?? [];
  const name = shortHoldName(grade.bestLabel, familyOf(session)).replace(/ \(.*\)$/, "");
  return hand.length === 5 ? <><HeldCards hand={hand} mask={grade.bestMask} /> · {name}</> : name;
};
/** Credits lost, with dollars beside; on a multi-line machine, across every line. */
const cost = (grade: Grade, session: Session) => {
  const value = multiLine(session) ? grade.totalEvLoss : grade.evLoss;
  return <>
    <span className="grade-cost-value">{value.toFixed(3)} <span className="grade-cost-dollars">({dollarsFor(value, session.machineSnapshot.denominationCents)})</span></span>
    {multiLine(session) && <span className="grade-cost-lines">all {session.machineSnapshot.lines} lines</span>}
  </>;
};

/** Optimal hold: one line, closed; "Compare holds" opens the ranked holds with the runner-up explained. */
export function OptimalFeedback({ grade, session, open, onToggle }: { grade: Grade; session: Session; open: boolean; onToggle: () => void }) {
  const id = `holds-${session.state.handId ?? "hand"}`;
  const hand = session.state.analysis?.hand ?? [];
  const { of } = placeOf(grade, session);
  return <div className="grade grade-optimal" role="status">
    <Verdict tone="optimal" title="Optimal hold" sub={open && of ? `Best of ${of} holds` : hand.length === 5
      ? <><HeldCards hand={hand} mask={grade.chosenMask} /> · {shortHoldName(grade.chosenLabel, familyOf(session))}</> : shortHoldName(grade.chosenLabel, familyOf(session))}>
      {!open && canCompare(session) && <ShowHolds open={false} onToggle={onToggle} id={id} />}
    </Verdict>
    <Holds grade={grade} session={session} open={open} onToggle={onToggle} id={id} />
  </div>;
}

/** A weaker hold was played: where it ranked and what it cost, then the ranked holds with the player's own explained. */
export function MistakeFeedback({ grade, session, open, onToggle }: { grade: Grade; session: Session; open: boolean; onToggle: () => void }) {
  const id = `holds-${session.state.handId ?? "hand"}`;
  const { place, of } = placeOf(grade, session);
  return <div className="grade grade-mistake" role="status">
    <Verdict tone="mistake" title="A different hold was stronger"
      sub={<>{of > 0 && <span className="verdict-rank">Yours: {ordinal(place)} best of {of} holds</span>}Best: {bestLine(grade, session)}</>} cost={cost(grade, session)}>
      {!open && canCompare(session) && <ShowHolds open={false} onToggle={onToggle} id={id} />}
    </Verdict>
    <Holds grade={grade} session={session} open={open} onToggle={onToggle} id={id} />
  </div>;
}

/** Warn-before-draw: the hand pauses before the draw, with the two choices on top. The best cards are outlined on the table. */
export function HoldReview({ grade, session, busy, open, onToggle, onUseBest, onDrawAnyway }: {
  grade: Grade; session: Session; busy: boolean; open: boolean; onToggle: () => void; onUseBest: () => void; onDrawAnyway: () => void;
}) {
  const id = `review-${session.state.handId ?? "hand"}`;
  return <div className="grade grade-review" role="alert">
    <Verdict tone="review" title="A different hold was stronger" sub={<>Best: {bestLine(grade, session)}</>} cost={cost(grade, session)}>
      {!open && canCompare(session) && <ShowHolds open={false} onToggle={onToggle} id={id} />}
    </Verdict>
    <div className="feedback-actions">
      <Button variant="gold" icon="restore" disabled={busy} onClick={onUseBest}>Use best hold</Button>
      <Button variant="secondary" data-play-action="submit" disabled={busy} onClick={onDrawAnyway}>Draw anyway</Button>
    </div>
    <Holds grade={grade} session={session} open={open} onToggle={onToggle} id={id} />
  </div>;
}
