import { useState } from "react";
import type { Session } from "@perfect-draw/shared";
import { CardFace } from "./CardFace";
import { cardName, maskIndexes, shortCard, suitName } from "./cards";
import { compareHolds, comparisonSummary, oneIn } from "./hold-breakdown";
import type { HoldComparison as Comparison } from "./hold-breakdown";
import { EvBar, EvLegend, category, deltaClass, runnerUpMask } from "./HoldComparison";
import { heldName, shortHoldName } from "./hold-names";
import { betShare, comparedUnit, rankedShares } from "../components/ui";
import { Icon } from "../components/Icons";
import { ExplainPanel } from "../ai/ExplainPanel";
import { familyName } from "../components/UiHelpers";
import { findPaytable } from "../paytables/catalog";
import { handPaytableId } from "../services/bet";
import { preferencesService } from "../services/preferences";
import { useAppStore } from "../state/app-store";
import { encodeAnalyzerQuery } from "../analyzer/hand-input";

type Grade = NonNullable<Session["state"]["feedback"]>;
type Ranked = { mask: number; label: string; ev: number; rank: number };

/** Holds shown before the "⋯" gap; the player's own hold is added below it when it ranks lower. */
const SHOWN = 5;
const EPSILON = 1e-9;

/** 1st, 2nd, 3rd, 11th, 22nd… */
export function ordinal(value: number) {
  const tens = value % 100, ones = value % 10;
  return `${value}${tens >= 11 && tens <= 13 ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th"}`;
}

/** Every hold best first, each with its place (holds worth the same share a place). */
export function rankHolds(results: readonly { mask: number; label: string; ev: number }[]): Ranked[] {
  const sorted = [...results].sort((x, y) => y.ev - x.ev);
  return sorted.map(row => ({ mask: row.mask, label: row.label, ev: row.ev, rank: 1 + sorted.filter(other => other.ev > row.ev + EPSILON).length }));
}

/** The held cards as text ("K♦ J♦"), each in its suit's colour. */
export function HeldCards({ hand, mask }: { hand: readonly number[]; mask: number }) {
  const held = maskIndexes(mask);
  if (!held.length) return <span className="held-text">Draw five</span>;
  return <span className="held-text">{held.map(index => <span key={index} className={`suit-${suitName(hand[index])}`}>{shortCard(hand[index])}</span>)}</span>;
}

/**
 * The dealt hand, marked against the best hold: raised with a gold edge = the best hold keeps it; red = the player's
 * hold differed on that card (kept by mistake when flat, should have been kept when raised); faded = neither keeps it.
 */
function DealtRow({ hand, bestMask, chosenMask }: { hand: readonly number[]; bestMask: number; chosenMask: number }) {
  const differs = bestMask !== chosenMask;
  const state = (index: number) => {
    const best = (bestMask >> index) & 1, mine = (chosenMask >> index) & 1;
    return best && mine ? "is-kept" : mine ? "is-wrong" : best ? "is-missed" : "is-dropped";
  };
  const names = (mask: number) => maskIndexes(mask).map(index => cardName(hand[index])).join(", ") || "nothing";
  return <div className="dealt">
    <div className="dealt-row" role="img" aria-label={`Dealt ${hand.map(cardName).join(", ")}. The best hold keeps ${names(bestMask)}.${differs ? ` You kept ${names(chosenMask)}.` : ""}`}>
      <span className="dealt-label" aria-hidden="true">Dealt</span>
      {hand.map((card, index) => <span key={`${card}-${index}`} className={`mini-card dealt-card ${state(index)}`}><CardFace card={card} variant="compact" /></span>)}
    </div>
    <p className="dealt-key" aria-hidden="true"><span><i className="dealt-swatch is-best" />Raised: best hold</span>{differs && <span><i className="dealt-swatch is-wrong" />Red: yours differed</span>}</p>
  </div>;
}

/** The final hands that make most of the difference, as chips (green: the best hold gains; red: it gives up). */
function Differences({ comparison, coins }: { comparison: Comparison; coins: number }) {
  const unit = comparedUnit([comparison.a.ev, comparison.b.ev], coins);
  const rows = comparison.rows.filter(row => Math.abs(row.delta) >= 0.01 * coins).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 5);
  if (!rows.length) return null;
  return <ul className="hold-chips" aria-label="Biggest differences, for the best hold">
    {rows.map(row => <li key={row.rank} className={row.delta > 0 ? "is-plus" : "is-minus"}><i className={`ev-swatch seg-${category(row.rank)}`} />{row.name} {betShare(row.delta, coins, { ...unit, signed: true })}</li>)}
  </ul>;
}

/** "1 in 3.9", with the "1 in" in its own span: phones drop it from the cells and show it once in the headers. */
function Odds({ text }: { text: string }) {
  return text.startsWith("1 in ") ? <><span className="hold-table-oneIn">1 in </span>{text.slice(5)}</> : <>{text}</>;
}

/** The chances of every final hand for both holds; shaded rows decide the comparison. */
function Breakdown({ comparison, otherLabel, coins }: { comparison: Comparison; otherLabel: string; coins: number }) {
  const unit = comparedUnit([comparison.a.ev, comparison.b.ev], coins);
  return <table className="hold-table">
    <caption className="visually-hidden">Chance of each final hand for the best hold and {otherLabel.toLowerCase()}, and the difference it makes as a share of your bet</caption>
    <thead><tr><th scope="col">Makes</th><th scope="col">Best<span className="hold-table-unit"> 1 in</span></th><th scope="col">{otherLabel}<span className="hold-table-unit"> 1 in</span></th><th scope="col"><abbr title="Difference, as a share of your bet">±</abbr></th></tr></thead>
    <tbody>{comparison.rows.map(row => <tr key={row.rank} className={comparison.decisive.includes(row.rank) ? "is-decisive" : ""}>
      <th scope="row"><i className={`ev-swatch seg-${category(row.rank)}`} /><span className="hold-table-name">{row.name}</span> <span className="hold-table-pay">{row.a.pay.toLocaleString("en-US")}</span></th>
      <td><Odds text={oneIn(row.a.count, comparison.a.drawCount)} /></td>
      <td><Odds text={oneIn(row.b.count, comparison.b.drawCount)} /></td>
      <td className={deltaClass(row.delta)}>{betShare(row.delta, coins, { ...unit, signed: true })}</td>
    </tr>)}</tbody>
    <tfoot><tr><th scope="row">Wins on</th><td>{(comparison.a.winProbability * 100).toFixed(1)}%</td><td>{(comparison.b.winProbability * 100).toFixed(1)}%</td><td /></tr></tfoot>
  </table>;
}

/**
 * The hold feedback's body: the dealt hand marked against the best hold, then the top holds ranked. One row is open at
 * a time and compares itself with the best: why in one sentence, the value bars, then the biggest differences or (once
 * the player asks, and from then on) the full chances table.
 */
export function HoldOptions({ session, grade, onHide }: { session: Session; grade: Grade; onHide: () => void }) {
  const analysis = session.state.analysis!;
  const hand = analysis.hand;
  const familyId = analysis.familyId;
  const ranked = rankHolds(analysis.results);
  const runnerUp = runnerUpMask(analysis.results, grade.bestMask);
  const mine = grade.chosenMask;
  const firstOpen = grade.correct ? runnerUp : mine;
  const [open, setOpen] = useState<number | null>(firstOpen);
  const [explaining, setExplaining] = useState(false);
  const full = useAppStore(state => state.fullBreakdown);
  const setFull = (value: boolean) => void preferencesService.setFullBreakdown(value);

  // The best hold first, as graded; then the rest in order.
  const best = ranked.find(row => row.mask === grade.bestMask) ?? ranked[0];
  const ordered = [best, ...ranked.filter(row => row !== best)];
  const top = ordered.slice(0, SHOWN);
  const own = ordered.find(row => row.mask === mine);
  const below = own && !top.includes(own) ? own : null;
  const who = (mask: number): { name: "Your hold" | "The runner-up" | "This hold"; short: string } =>
    mask === mine ? { name: "Your hold", short: "Yours" } : mask === runnerUp ? { name: "The runner-up", short: "Runner-up" } : { name: "This hold", short: "This hold" };
  const compared = open ?? firstOpen ?? mine;
  const paytableId = handPaytableId(session);
  const coins = session.state.handCoins ?? session.machineSnapshot.coins;

  const format = rankedShares([...top, ...below ? [below] : []].map(item => item.ev), coins);

  const row = (item: Ranked) => {
    const isBest = item === best, isMine = item.mask === mine, isOpen = !isBest && open === item.mask;
    const gap = best.ev - item.ev;
    const head = <>
      <span className="hold-option-rank">{item.rank}</span>
      <span className="hold-option-main">
        <span className="hold-option-cards"><HeldCards hand={hand} mask={item.mask} />{isMine && <small>yours</small>}</span>
        <span className="hold-option-name">{heldName(item.label, item.mask, familyId, shortHoldName)}</span>
      </span>
      <span className="hold-option-ev">{betShare(item.ev, coins, format)}{!isBest && <>{" "}<span className="hold-option-gap">{gap > EPSILON ? betShare(-gap, coins, format) : "same"}</span></>}</span>
    </>;
    const comparison = isOpen ? compareHolds(analysis, best.mask, item.mask) : null;
    const label = who(item.mask);
    return <li key={item.mask} className={`hold-option ${isBest ? "is-best" : ""} ${isMine ? "is-mine" : ""} ${isOpen ? "is-open" : ""}`}>
      {isBest ? <div className="hold-option-head">{head}<span className="hold-option-chevron" /></div>
        : <button type="button" className="hold-option-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : item.mask)}>
          {head}<span className="hold-option-chevron"><Icon name="chevron-down" size={15} /></span></button>}
      {comparison && <div className="hold-option-body" role="region" aria-label={`Why the best hold beats ${label.name.toLowerCase()}`}>
        <p className="hold-option-why">{comparisonSummary(comparison, { a: "The best hold", b: label.name }, coins)}</p>
        <div className="ev-bars">
          <EvBar label="Best" comparison={comparison} side="a" scale={Math.max(comparison.a.ev, comparison.b.ev, EPSILON)} coins={coins} />
          <EvBar label={label.short} comparison={comparison} side="b" scale={Math.max(comparison.a.ev, comparison.b.ev, EPSILON)} coins={coins} />
          <EvLegend comparison={comparison} />
        </div>
        {full ? <Breakdown comparison={comparison} otherLabel={label.short} coins={coins} /> : <Differences comparison={comparison} coins={coins} />}
        <button type="button" className="link-button hold-option-more" aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? "Hide breakdown" : "Full breakdown: chances for every hand"}</button>
      </div>}
    </li>;
  };

  return <div className="hold-options">
    <DealtRow hand={hand} bestMask={grade.correct ? mine : grade.bestMask} chosenMask={mine} />
    <ol className="hold-option-list" aria-label="Top holds, best first">
      {top.map(row)}
      {below && <li className="hold-option-gap-row" aria-hidden="true">⋯</li>}
      {below && row(below)}
    </ol>
    <div className="hold-options-foot">
      <a className="link-button" href={`#/analyze?${encodeAnalyzerQuery({ hand, paytableId, coins, held: mine })}`}>Open in analyzer</a>
      <button type="button" className="link-button" aria-expanded={explaining} onClick={() => setExplaining(!explaining)}>Explain with AI</button>
      <button type="button" className="link-button hold-options-hide" onClick={onHide}>Hide<Icon name="chevron-down" size={14} /></button>
    </div>
    {explaining && compared !== null && (() => {
      const comparison = compareHolds(analysis, best.mask, compared);
      const label = who(compared);
      return <ExplainPanel paytableId={paytableId} input={{
        hand, gameName: familyName(familyId), payTableName: findPaytable(paytableId)?.name ?? "this pay table", coins,
        best: { mask: best.mask, name: heldName(best.label, best.mask, familyId) },
        other: { mask: compared, name: heldName(comparison.b.label, compared, familyId), role: label.name },
        comparison, summary: comparisonSummary(comparison, { a: "The best hold", b: label.name }, coins),
      }} />;
    })()}
  </div>;
}
