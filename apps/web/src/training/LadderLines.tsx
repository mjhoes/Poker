import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Modal } from "../components/UiHelpers";
import { gradeLabel } from "../table/hold-names";
import type { LadderChart } from "../worker/engine-api";
import { ALTERNATIVES_NOTE } from "./chart-text";
import { holdValueText } from "./hold-values";
import { ladderNewest } from "./plans";
import type { LadderState } from "./plans";

/** Where a player is on a chart: the newest line, the learned ones, and the line of the hand just answered. */
type Place = { newest: number | null; learned: (line: number) => boolean; hand?: number | null };

/** What the numbers beside a chart's holds mean. */
export function LadderValuesNote({ chart }: { chart: LadderChart }) {
  return <p className="ladder-values-note">The percentage is what each hold is worth on average, as a share of your bet. Under it is the
    usual range (the middle 80% of hands). Holds worth 10 bets or more show “×”.{" "}
    Ranges can overlap: when a hand has two of these holds, play the one nearer the top.
    {chart.lines.some(line => line.alternatives) && ` ${ALTERNATIVES_NOTE}`}</p>;
}

/** A chart's lines in order, each hold with what it's worth. `focusNewest`: a dialog opens at the newest line. */
export function LadderLines({ chart, newest, learned, hand, focusNewest = false }: Place & { chart: LadderChart; focusNewest?: boolean }) {
  return <ol className="ladder-lines">{chart.lines.map((line, index) => {
    const status = [!line.dealable ? "No deal to practice" : index === newest ? "Learning" : learned(index) ? "Learned" : "", index === hand ? "This hand" : ""].filter(Boolean).join(" · ");
    const focus = focusNewest && index === newest ? { tabIndex: -1, "data-autofocus": "" } : {};
    return <li key={index} className={index === newest ? "is-current" : learned(index) ? "is-learned" : ""} aria-current={index === newest ? "step" : undefined} {...focus}>
      <span className="ladder-line-number" aria-hidden="true">{index + 1}</span>
      <div>
        {(line.alternatives ?? [line.label]).map((label, at) => {
          const value = line.values[at], text = value && holdValueText(value, chart.coins);
          return <div key={label} className="ladder-hold"><span>{at > 0 && "else "}{gradeLabel(label, chart.familyId)}</span>{" "}
            {text && <span className="ladder-value"><strong>{text.typical}</strong>{text.range && <>{" "}<small>{text.range}</small></>}</span>}</div>;
        })}
        {status && <small className="ladder-status">{status}</small>}
      </div>
    </li>;
  })}</ol>;
}

/**
 * "See the full ladder": the whole chart in a dialog, open at the newest line. Not while a hand waits for its answer
 * (`playing`): the chart would answer it.
 */
export function FullLadder({ chart, ladder, playing = false, hand = null }: { chart: LadderChart | undefined; ladder: LadderState; playing?: boolean; hand?: number | null }) {
  const [open, setOpen] = useState(false);
  // A hand dealt in another tab closes it, for good.
  useEffect(() => { if (playing) setOpen(false); }, [playing]);
  return <>
    <button type="button" className="link-button" disabled={!chart || playing} onClick={() => setOpen(true)}>See the full ladder</button>
    {open && !playing && chart && createPortal(<Modal className="ladder-dialog" title={`${ladder.tier} ladder`} onClose={() => setOpen(false)}
      subtitle={`${chart.lines.length} lines, read from the top · ${Math.min(ladder.lines.length, ladder.step - 1)} of ${ladder.lines.length} learned`}>
      <LadderValuesNote chart={chart} />
      <LadderLines chart={chart} newest={ladderNewest(ladder)} learned={line => ladder.lines.slice(0, ladder.step - 1).includes(line)} hand={hand} focusNewest />
    </Modal>, document.body)}
  </>;
}
