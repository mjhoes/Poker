import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { liveQuery } from "dexie";
import type { Machine, Records, Session } from "@perfect-draw/shared";
import { db, live } from "../data/db";
import { findPaytable } from "../paytables/catalog";
import { RAW_DECISION_RETENTION_DAYS } from "../services/retention";
import { money, plural } from "../components/UiHelpers";
import { Button, CoinAmount } from "../components/ui";
import { encodeAnalyzerQuery } from "../analyzer/hand-input";
import { extrasOf, joinExtras } from "../services/held-extras";
import { HoldStrip } from "./Feedback";
import { gradeLabel, heldName, pairNames } from "./hold-names";

type Decision = Records["decisions"];
/** The misses shown before "Show all". */
export const REPORT_MISSES_SHOWN = 5;

const number = (value: number) => value.toLocaleString();
const missCount = (count: number, noun = "miss") => `${number(count)} ${noun}${count === 1 ? "" : "es"}`;
const Ev = ({ value, session }: { value: number; session: Session }) =>
  <CoinAmount amount={value} denominationCents={session.machineSnapshot.denominationCents} digits={3} />;
/** A miss's cost on every line it was played on: the same figure the session's EV lost adds up. */
const costOf = (row: Pick<Decision, "evLoss" | "lines">) => row.evLoss * row.lines;

/** First answers that lost EV, the costliest first (equal costs in the order they were played). */
function useSessionMisses(sessionId: string) {
  const [misses, setMisses] = useState<Decision[] | null>(null);
  useEffect(() => {
    setMisses(null);
    const subscription = liveQuery(async () => (await db.records("decisions").where("sessionId").equals(sessionId).toArray())
      .filter(row => live(row) && !row.isCorrection && row.evLoss > 1e-9))
      .subscribe({
        next: rows => setMisses([...rows].sort((a, b) => costOf(b) - costOf(a) || a.handIndexInSession - b.handIndexInSession)),
        error: () => setMisses([]),
      });
    return () => subscription.unsubscribe();
  }, [sessionId]);
  return misses;
}

/** The best hold to drill: the one whose misses cost the most in all, else the most repeated mistake's. */
export function drillLabel(misses: readonly Pick<Decision, "bestLabel" | "evLoss" | "lines">[] | null, topMistakes: Session["summary"]["topMistakes"]) {
  const totals = new Map<string, number>();
  for (const miss of misses ?? []) totals.set(miss.bestLabel, (totals.get(miss.bestLabel) ?? 0) + costOf(miss));
  const costliest = [...totals].sort((a, b) => b[1] - a[1])[0]?.[0];
  return costliest ?? topMistakes[0]?.label.split(" → ")[0];
}

/** A repeated mistake's two holds, named from its hands while all of them are still kept (the summary has only labels). */
function repeatedNames(mistake: { label: string; count: number }, missed: readonly Decision[], familyId: string) {
  const [bestLabel, chosenLabel = ""] = mistake.label.split(" → ");
  const hands = missed.filter(miss => miss.bestLabel === bestLabel && miss.chosenLabel === chosenLabel);
  const extras = hands.length === mistake.count ? hands.map(extrasOf).reduce(joinExtras) : undefined;
  return pairNames({ bestLabel, chosenLabel, extras }, familyId);
}

function MissRow({ miss, session, familyId }: { miss: Decision; session: Session; familyId: string }) {
  const tableName = miss.paytableId !== session.machineSnapshot.paytableId ? findPaytable(miss.paytableId)?.name : null;
  return <li className="report-miss">
    <div className="report-miss-head">
      <span>Hand {String(miss.handIndexInSession).padStart(3, "0")}{tableName ? ` · ${tableName}` : ""}</span>
      <strong>Cost <Ev value={costOf(miss)} session={session} /></strong>
    </div>
    <div className="hold-strips">
      <HoldStrip label="Your hold" description={heldName(miss.chosenLabel, miss.chosenMask, familyId)} mask={miss.chosenMask} hand={miss.dealtCards} />
      <HoldStrip label="Best hold" description={heldName(miss.bestLabel, miss.bestMask, familyId)} mask={miss.bestMask} hand={miss.dealtCards} />
    </div>
    <a className="analyzer-link" href={`#/analyze?${encodeAnalyzerQuery({ hand: miss.dealtCards, paytableId: miss.paytableId, coins: miss.coins, held: miss.chosenMask })}`}>Open in analyzer</a>
  </li>;
}

/**
 * A closed session's page: the report takes the table's place. It leads with one line of results, then any training
 * plan's outcome, the figures, the hands missed (costliest first) and what to do next.
 */
export function SessionReport({ session, machine, notes, busy, onDrill, onPlayAgain, onOpen }: {
  session: Session; machine: Machine | undefined; notes?: ReactNode; busy: boolean;
  onDrill: (label: string) => void; onPlayAgain: () => void; onOpen: (path: "/" | "/train" | "/cruise") => void;
}) {
  const summary = session.summary;
  const familyId = findPaytable(session.machineSnapshot.paytableId)?.familyId ?? "jacks_or_better";
  const freePlay = session.mode === "free_play";
  const missed = useSessionMisses(session.id);
  const [showAll, setShowAll] = useState(false);
  const errorRate = summary.hands ? `${((summary.errors / summary.hands) * 100).toFixed(1)}%` : "—";
  const shown = missed ? showAll ? missed : missed.slice(0, REPORT_MISSES_SHOWN) : [];
  // Misses older than the raw-decision retention window live on only as daily totals: counted above, not listed.
  const archived = missed ? Math.max(0, summary.errors - missed.length) : 0;
  // Only mistakes made more than once: the list of misses already shows each one.
  const repeated = summary.topMistakes.filter(mistake => mistake.count > 1);
  const topLabel = drillLabel(missed, summary.topMistakes);
  const machineUsable = !!machine && !machine.deletedAt;

  return <section className="panel panel-pad session-summary session-report" aria-label="Session report">
    <div className="panel-title"><div><p className="eyebrow">SESSION REPORT</p><h2>How this session went</h2></div></div>
    <p className="report-headline">
      <span>{plural(summary.hands, "hand")}</span>
      <span>{missCount(summary.errors)}{summary.hands ? ` (${errorRate})` : ""}</span>
      <span><Ev value={summary.evLost} session={session} /> EV lost</span>
      {freePlay && summary.hands > 0 && <span className={summary.netCents < 0 ? "negative" : "positive"}>Net {money(summary.netCents)}</span>}
    </p>
    {notes}
    {/* What the headline doesn't say about a wagered session (its net is in the headline). */}
    {freePlay && <div className="detail-grid">
      <div className="detail"><label>Coin-in</label><strong className="summary-number">{money(summary.coinInCents)}</strong></div>
      <div className="detail"><label>Biggest hit</label><strong className="summary-number">{money(summary.biggestWinCents)}</strong></div>
    </div>}

    <div className="report-section">
      <p className="eyebrow">HANDS YOU MISSED</p>
      {missed === null ? <div className="skeleton" style={{ minHeight: 60 }} />
      : missed.length ? <>
        <ol className="report-misses">{shown.map(miss => <MissRow key={miss.id} miss={miss} session={session} familyId={familyId} />)}</ol>
        {missed.length > REPORT_MISSES_SHOWN && <button className="text-button" type="button" aria-expanded={showAll} onClick={() => setShowAll(value => !value)}>
          {showAll ? `Show the ${REPORT_MISSES_SHOWN} costliest` : `Show all ${number(missed.length)} misses`}</button>}
        {missed.length > REPORT_MISSES_SHOWN && !showAll && <p className="settings-copy">The {REPORT_MISSES_SHOWN} costliest of {number(missed.length)}.</p>}
      </> : summary.errors === 0 ? <p className="settings-copy">No misses this session.</p> : null}
      {archived > 0 && <p className="settings-copy">{missCount(archived, "older miss")} {archived === 1 ? "isn't" : "aren't"} listed: hand details are kept for {RAW_DECISION_RETENTION_DAYS} days. The figures above still count {archived === 1 ? "it" : "them"}.</p>}
    </div>

    {missed && repeated.length > 0 && <div className="report-section">
      <p className="eyebrow">MOST REPEATED MISTAKES</p>
      {repeated.map((mistake, index) => {
        const names = repeatedNames(mistake, missed, familyId);
        return <div className="list-row" key={`${mistake.label}-${index}`}>
          <div className="list-main"><strong>{names.best} → {names.chosen}</strong><span>{plural(mistake.count, "time")}</span></div>
        </div>;
      })}
    </div>}

    <div className="report-section report-next">
      <p className="eyebrow">WHAT'S NEXT</p>
      <div className="report-actions">
        {machineUsable && topLabel && <Button variant="gold" icon="cards" disabled={busy} onClick={() => onDrill(topLabel)}>Drill: {gradeLabel(topLabel, familyId)}</Button>}
        {session.pace ? <Button variant="secondary" icon="play" onClick={() => onOpen("/cruise")}>Back to Cruise</Button>
        : session.training || (session.mode !== "free_play" && session.mode !== "drill") ? <Button variant="secondary" icon="play" onClick={() => onOpen("/train")}>Back to Train</Button>
        : machineUsable && <Button variant={topLabel ? "secondary" : "gold"} icon="play" disabled={busy} onClick={onPlayAgain}>Play this machine again</Button>}
        <Button variant="secondary" onClick={() => onOpen("/")}>Back to machines</Button>
      </div>
      {!machineUsable && <p className="settings-copy">This session's machine was deleted, so it can't be played or drilled again.</p>}
    </div>
  </section>;
}
