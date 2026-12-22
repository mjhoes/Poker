import { useEffect, useRef, useState } from "react";
import type { Records, Session } from "@perfect-draw/shared";
import { db, live } from "../data/db";
import { betShare, dollarsFor } from "../components/ui";

type Decision = Pick<Records["decisions"], "coins" | "lines" | "isCorrection" | "deletedAt">;
type Bets = { id: string; hands: number; credits: number };

/** Credits bet on the hand in play, every line. */
const handBet = ({ state, machineSnapshot: config, mode }: Session) => (state.handCoins ?? config.coins) * (mode === "free_play" ? config.lines : 1);

/**
 * Credits bet on a Free Play session's graded hands, from its coin-in: the bet can change from hand to hand, and
 * coin-in follows it. A hand still being played is paid for but not graded yet, so its bet is left out. Null when the
 * coin-in can't be what those hands cost (a session from before it was recorded).
 */
export function wageredCredits(session: Session): number | null {
  const { summary, state, machineSnapshot: config } = session;
  const pending = state.phase === "holding" && state.handId ? handBet(session) : 0;
  const credits = summary.coinInCents / config.denominationCents - pending, perLine = credits / config.lines;
  return Number.isInteger(perLine) && perLine >= summary.hands && perLine <= 5 * summary.hands && perLine > 0 ? credits : null;
}
/** The bets a drill's hands were graded at (nothing is wagered), from its first answers. Null unless every hand is kept. */
export function drilledCredits(session: Session, decisions: readonly Decision[]): number | null {
  const answers = decisions.filter(row => live(row) && !row.isCorrection);
  return answers.length > 0 && answers.length === session.summary.hands ? answers.reduce((sum, row) => sum + row.coins * row.lines, 0) : null;
}

/** What a session's cost is a share of, or null when that isn't known. A drill's saved answers are read once, then each new hand adds its bet. */
function useGradedBets(session: Session): number | null {
  const { id, mode, summary: { hands }, state } = session, drill = mode !== "free_play";
  const known = useRef<Bets | null>(null);
  const [, refresh] = useState(0);
  if (known.current?.id === id && hands === known.current.hands + 1 && state.phase === "complete")
    known.current = { id, hands, credits: known.current.credits + handBet(session) };
  const bets = known.current?.id === id && known.current.hands === hands ? known.current.credits : null;
  useEffect(() => {
    if (!drill || !hands || bets !== null) return;
    let cancelled = false;
    db.records("decisions").where("sessionId").equals(id).toArray().then(rows => {
      const credits = cancelled ? null : drilledCredits(session, rows);
      if (credits !== null) { known.current = { id, hands, credits }; refresh(count => count + 1); }
    }, () => undefined);
    return () => { cancelled = true; };
  }, [drill, id, hands, bets]); // eslint-disable-line react-hooks/exhaustive-deps -- the session changes on every tap; its hands decide
  return drill ? bets : wageredCredits(session);
}

/**
 * What a session's mistakes cost: their share of everything bet on its hands, and dollars. `share` is null when the
 * bets aren't known (a drill whose hands were archived), so the dollars stand alone rather than beside a guess.
 */
export function useSessionCost(session: Session, long = false): { share: string | null; dollars: string } {
  const bets = useGradedBets(session), { evLost } = session.summary, format = { long: long && "bets" as const };
  return { share: evLost === 0 ? betShare(0, 1, format) : bets === null ? null : betShare(evLost, bets, format), dollars: dollarsFor(evLost, session.machineSnapshot.denominationCents) };
}
/** "3.9% ($2.47)", with "of your bets" when `long`, or "$2.47" alone. */
export function SessionCost({ session, long = false }: { session: Session; long?: boolean }) {
  const { share, dollars } = useSessionCost(session, long);
  if (share === null) return <span className="coin-amount">{dollars}</span>;
  return <span className="coin-amount"><span className="coin-amount-credits">{share}</span>{" "}<span className="coin-amount-dollars">({dollars})</span></span>;
}
