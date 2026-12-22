import type { Session } from "@perfect-draw/shared";
import type React from "react";
import { BetShare, Button } from "../components/ui";
import { Icon } from "../components/Icons";
import { CardFace } from "./CardFace";
import { cardName, maskIndexes } from "./cards";
import { ChartRule } from "./ChartRule";
import { HeldCards, HoldOptions, ordinal } from "./HoldOptions";
import { gradeLabel, heldName, shortHoldName } from "./hold-names";

type Grade = NonNullable<Session["state"]["feedback"]>;

export { gradeLabel };
const shortHeldName = (label: string, mask: number, session: Session) => heldName(label, mask, familyOf(session), shortHoldName);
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
    {cost && <span className="grade-cost"><span className="grade-cost-label">Cost </span>{cost}</span>}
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
  const name = heldName(grade.bestLabel, grade.bestMask, familyOf(session), (label, familyId) => shortHoldName(label, familyId).replace(/ \(.*\)$/, ""));
  return hand.length === 5 ? <><HeldCards hand={hand} mask={grade.bestMask} /> · {name}</> : name;
};
/** The cost as a share of this hand's bet, with dollars beside; on a multi-line machine the dollars cover every line. */
const cost = (grade: Grade, session: Session) => {
  const { machineSnapshot: config } = session, lines = multiLine(session) ? config.lines : 1;
  return <>
    <BetShare credits={grade.evLoss} coins={session.state.handCoins ?? config.coins} lines={lines} denominationCents={config.denominationCents} long />
    {lines > 1 && <span className="grade-cost-lines">all {lines} lines</span>}
  </>;
};

/** Optimal hold: one line, closed; "Compare holds" opens the ranked holds with the runner-up explained. */
export function OptimalFeedback({ grade, session, open, onToggle }: { grade: Grade; session: Session; open: boolean; onToggle: () => void }) {
  const id = `holds-${session.state.handId ?? "hand"}`;
  const hand = session.state.analysis?.hand ?? [];
  const { of } = placeOf(grade, session);
  return <div className="grade grade-optimal" role="status">
    <Verdict tone="optimal" title="Optimal hold" sub={open && of ? `Best of ${of} holds` : hand.length === 5
      ? <><HeldCards hand={hand} mask={grade.chosenMask} /> · {shortHeldName(grade.chosenLabel, grade.chosenMask, session)}</> : shortHeldName(grade.chosenLabel, grade.chosenMask, session)}>
      {!open && canCompare(session) && <ShowHolds open={false} onToggle={onToggle} id={id} />}
    </Verdict>
    <Holds grade={grade} session={session} open={open} onToggle={onToggle} id={id} />
  </div>;
}

/** A weaker hold was played: where it ranked, what it cost and the chart's rule, then the ranked holds with the player's own explained. */
export function MistakeFeedback({ grade, session, open, onToggle }: { grade: Grade; session: Session; open: boolean; onToggle: () => void }) {
  const id = `holds-${session.state.handId ?? "hand"}`;
  const { place, of } = placeOf(grade, session);
  return <div className="grade grade-mistake" role="status">
    <Verdict tone="mistake" title="A different hold was stronger"
      sub={<>{of > 0 && <span className="verdict-rank">Yours: {ordinal(place)} best of {of} holds</span>}Best: {bestLine(grade, session)}</>} cost={cost(grade, session)}>
      {!open && canCompare(session) && <ShowHolds open={false} onToggle={onToggle} id={id} />}
    </Verdict>
    <ChartRule grade={grade} session={session} />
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
    {/* Below the choices, so one that arrives after them can't move them under a finger. */}
    <ChartRule grade={grade} session={session} />
    <Holds grade={grade} session={session} open={open} onToggle={onToggle} id={id} />
  </div>;
}
