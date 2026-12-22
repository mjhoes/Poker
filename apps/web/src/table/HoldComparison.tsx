import { betShare, comparedUnit, dollarsFor } from "../components/ui";
import { maskIndexes, shortCard } from "./cards";
import { heldName } from "./hold-names";
import { compareHolds, comparisonSummary, oneIn, SHOWN_SHARE } from "./hold-breakdown";
import type { HandAnalysis } from "./hold-breakdown";
import type { HoldComparison as Comparison } from "./hold-breakdown";
import { ExplainPanel } from "../ai/ExplainPanel";
import { familyName } from "../components/UiHelpers";
import { findPaytable } from "../paytables/catalog";

/** Colour family for a final hand, shared by the bars and the table. */
export function category(rank: string) {
  if (rank.includes("ROYAL")) return "royal";
  if (rank === "STRAIGHT_FLUSH" || rank === "FIVE_KIND") return "sflush";
  if (rank.startsWith("FOUR_")) return "quads";
  return { FULL_HOUSE: "full", FLUSH: "flush", STRAIGHT: "straight", THREE_KIND: "trips", TWO_PAIR: "twopair" }[rank] ?? "pair";
}

/** What a hold's worth is made of: one segment per final hand, sized by its share of value. */
export function EvBar({ label, comparison, side, scale, coins }: { label: string; comparison: Comparison; side: "a" | "b"; scale: number; /** The bet, per line. */ coins: number }) {
  const hold = comparison[side], unit = comparedUnit([comparison.a.ev, comparison.b.ev], coins);
  return <div className="ev-bar-row">
    <span className="ev-bar-label">{label}</span>
    <span className="ev-bar" role="img" aria-label={`${label}: worth ${betShare(hold.ev, coins, { inBets: unit.inBets, long: true })}, ${hold.rows.filter(row => row.ev > SHOWN_SHARE * coins).map(row => `${row.name} ${betShare(row.ev, coins, unit)}`).join(", ")}`}>
      {hold.rows.filter(row => row.ev > 0).map(row => <span key={row.rank} className={`ev-seg seg-${category(row.rank)}`}
        style={{ width: `${(row.ev / scale) * 100}%` }} title={`${row.name}: ${betShare(row.ev, coins, { ...unit, long: true })}`} />)}
    </span>
    <strong className="ev-bar-value">{betShare(hold.ev, coins, { inBets: unit.inBets })}</strong>
  </div>;
}

const GENERIC: Record<string, string> = { royal: "Royal", sflush: "Straight flush", quads: "Four of a kind", full: "Full house", flush: "Flush", straight: "Straight", trips: "Three of a kind", twopair: "Two pair", pair: "High pair" };

/** One swatch per colour in the bars, named as the pay table names the hand when only one hand has that colour. */
export function EvLegend({ comparison }: { comparison: Comparison }) {
  const rows = comparison.rows.filter(row => row.a.ev > 0.005 || row.b.ev > 0.005);
  const keys = [...new Set(rows.map(row => category(row.rank)))];
  return <p className="ev-legend">{keys.map(key => {
    const named = rows.filter(row => category(row.rank) === key);
    return <span key={key}><i className={`ev-swatch seg-${key}`} />{named.length === 1 ? named[0].name : GENERIC[key]}</span>;
  })}</p>;
}

/** Green where the best hold gains, red where it gives up. */
export const deltaClass = (delta: number) => delta > 1e-9 ? "is-plus" : delta < -1e-9 ? "is-minus" : "";

/** The strongest hold worth strictly less than the best. */
export function runnerUpMask(results: readonly { mask: number; ev: number }[], bestMask: number) {
  const ranked = [...results].sort((x, y) => y.ev - x.ev);
  const bestEv = results.find(row => row.mask === bestMask)?.ev ?? ranked[0]?.ev ?? 0;
  return (ranked.find(row => row.mask !== bestMask && row.ev < bestEv - 1e-9) ?? ranked.find(row => row.mask !== bestMask))?.mask ?? null;
}

/**
 * Side-by-side breakdown of two holds: for each final hand, how likely it is and what it adds to the hold's worth
 * (chance × pay). The analyzer picks `other` from its ranked list.
 */
export function HoldComparisonPanel({ analysis, bestMask, other, mine, coins, denominationCents, context }: {
  analysis: HandAnalysis & { hand: readonly number[] }; bestMask: number; other: number;
  /** The player's own hold, named "Your hold" when compared. */ mine: number | null;
  /** The bet, per line: values are shares of it. */ coins: number;
  /** Dollars are shown beside when known. */ denominationCents: number | null;
  /** The table, which the AI explanation names; without it there is no Explain. */ context?: { paytableId: string };
}) {
  const runnerUp = runnerUpMask(analysis.results, bestMask);
  const familyId = analysis.familyId;
  const comparison = compareHolds(analysis, bestMask, other);
  const otherName = mine !== null && other === mine ? "Your hold" : other === runnerUp ? "The runner-up" : "This hold";
  const bShort = otherName === "The runner-up" ? "Runner-up" : otherName;
  const unit = comparedUnit([comparison.a.ev, comparison.b.ev], coins);
  const scale = Math.max(comparison.a.ev, comparison.b.ev, 1e-9);
  const dollars = (value: number) => denominationCents === null ? "" : ` (${dollarsFor(value, denominationCents)})`;
  const heldShort = (mask: number) => maskIndexes(mask).map(index => shortCard(analysis.hand[index])).join(" ") || "Draw five";

  return <section className="why" aria-label="Why the best hold is better">
    <p className="why-summary">{comparisonSummary(comparison, { a: "The best hold", b: otherName }, coins)}</p>

    <div className="ev-bars">
      <EvBar label="Best hold" comparison={comparison} side="a" scale={scale} coins={coins} />
      <EvBar label={bShort} comparison={comparison} side="b" scale={scale} coins={coins} />
      <EvLegend comparison={comparison} />
    </div>

    <div className="why-table-wrap">
      <table className="why-table">
        <caption className="visually-hidden">Final hands each hold can make, their chances and what they add to its worth, as a share of your bet</caption>
        <thead>
          <tr><th scope="col" rowSpan={2}>Final hand</th><th scope="colgroup" colSpan={2}>Best hold · {heldShort(bestMask)}<span className="why-hold-label">{heldName(comparison.a.label, bestMask, familyId)}</span></th><th scope="colgroup" colSpan={2}>{bShort} · {heldShort(other)}<span className="why-hold-label">{heldName(comparison.b.label, other, familyId)}</span></th><th scope="col" rowSpan={2}>Difference</th></tr>
          <tr><th scope="col">Chance</th><th scope="col">Value</th><th scope="col">Chance</th><th scope="col">Value</th></tr>
        </thead>
        <tbody>{comparison.rows.map(row => <tr key={row.rank} className={comparison.decisive.includes(row.rank) ? "is-decisive" : ""}>
          <th scope="row"><i className={`ev-swatch seg-${category(row.rank)}`} />{row.name}<span className="why-pay"> pays {row.a.pay.toLocaleString("en-US")}</span></th>
          <td data-label="Best">{oneIn(row.a.count, comparison.a.drawCount)}</td><td data-label="worth">{betShare(row.a.ev, coins, unit)}</td>
          <td data-label={bShort}>{oneIn(row.b.count, comparison.b.drawCount)}</td><td data-label="worth">{betShare(row.b.ev, coins, unit)}</td>
          <td data-label="Difference" className={deltaClass(row.delta)}>{betShare(row.delta, coins, { ...unit, signed: true })}</td>
        </tr>)}</tbody>
        <tfoot>
          <tr><th scope="row">Wins on</th><td colSpan={2} data-label="Best">{(comparison.a.winProbability * 100).toFixed(1)}% of draws</td><td colSpan={2} data-label={bShort}>{(comparison.b.winProbability * 100).toFixed(1)}% of draws</td><td className="why-empty" /></tr>
          <tr><th scope="row">Worth</th><td colSpan={2} data-label="Best"><strong>{betShare(comparison.a.ev, coins, unit)}</strong>{dollars(comparison.a.ev)}</td><td colSpan={2} data-label={bShort}><strong>{betShare(comparison.b.ev, coins, unit)}</strong>{dollars(comparison.b.ev)}</td>
            <td data-label="Difference" className={deltaClass(comparison.delta)}><strong>{betShare(comparison.delta, coins, { ...unit, signed: true })}</strong></td></tr>
        </tfoot>
      </table>
    </div>
    <p className="why-note">Value = chance × pay, as a share of your bet. {comparison.a.drawCount.toLocaleString("en-US")} possible draws for the best hold; {comparison.b.drawCount.toLocaleString("en-US")} for {otherName.toLowerCase().replace(/^the /, "the ")}.</p>
    {context && <ExplainPanel paytableId={context.paytableId} input={{
      hand: analysis.hand, gameName: familyName(familyId), payTableName: findPaytable(context.paytableId)?.name ?? "this pay table", coins,
      best: { mask: bestMask, name: heldName(comparison.a.label, bestMask, familyId) },
      other: { mask: other, name: heldName(comparison.b.label, other, familyId), role: otherName === "Your hold" ? "Your hold" : otherName === "The runner-up" ? "The runner-up" : "This hold" },
      comparison, summary: comparisonSummary(comparison, { a: "The best hold", b: otherName }, coins),
    }} />}

  </section>;
}
