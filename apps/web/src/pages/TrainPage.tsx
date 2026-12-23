import { useEffect, useState } from "react";
import type { Machine } from "@perfect-draw/shared";
import { Badge, Button, betShare, dollarsFor } from "../components/ui";
import type { Run } from "../hooks/useActionRunner";
import { errorMessage } from "../hooks/useActionRunner";
import { useLatestRead } from "../hooks/useLatestRead";
import { gradeLabel, pairNames } from "../table/hold-names";
import { findPaytable } from "../paytables/catalog";
import { trainingService } from "../services/training";
import { graduated, handsSeen, mastered, PAIR_FIXED_STREAK, priority, RARE_HANDS, reviewable, TARGETS_REFRESH_HANDS } from "../training/core";
import type { Card, ReviewScope, Target } from "../training/core";
import { useReview, useTrainingTable } from "../training/useTraining";
import { LadderPanel, SwitcherPanel } from "../training/RoundB";
import type { RoundBStart } from "../training/RoundB";

const number = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 0 });
const when = (at: number, now: number) => {
  if (at <= now) return "Due now";
  const minutes = Math.round((at - now) / 60_000);
  if (minutes < 60) return `In ${minutes} min`;
  const days = Math.round((at - now) / 86_400_000);
  return days < 1 ? `In ${Math.round(minutes / 60)} h` : days === 1 ? "Tomorrow" : `In ${days} days`;
};

/** Hands per review session, saved when it changes (10–200). */
function LengthSetting({ length, run }: { length: number; run: Run }) {
  const [text, setText] = useState(String(length));
  useEffect(() => setText(String(length)), [length]);
  const value = Number(text);
  const valid = Number.isInteger(value) && value >= 10 && value <= 200;
  return <label className="field cap-field"><span className="field-label">Hands per review</span>
    <span className="cap-row"><input aria-label="Hands per review" inputMode="numeric" value={text} onChange={event => setText(event.target.value)} />
      <Button variant="secondary" size="sm" disabled={!valid || value === length} onClick={() => void run(() => trainingService.setReviewLength(value), { success: `Reviews are now ${value} hands.` })}>Save</Button></span>
    {!valid && <small className="field-note">Between 10 and 200.</small>}</label>;
}

/** Which to use: the review keeps everything fresh; the Weakness Trainer fixes particular mistakes. */
function WhichTrainer() {
  return <section className="note-card train-which" aria-labelledby="which-title">
    <p className="eyebrow">REVIEW OR WEAKNESS TRAINER?</p><h3 id="which-title">Do the review daily, then the Weakness Trainer if you have time.</h3>
    <ul>
      <li><strong>Today's review keeps everything fresh.</strong> A set number of hands across all the holds you've played: the ones due first, then ones coming due and ones you've rarely been dealt. Its schedule spaces each hold out further every time you get it right.</li>
      <li><strong>The Weakness Trainer fixes particular mistakes.</strong> It deals the hands where the wrong hold you tend to choose looks right, again and again, until you get {PAIR_FIXED_STREAK} of them right in a row. Play it as long as you like.</li>
    </ul>
  </section>;
}

/**
 * The game's cards. A card hidden by an open quiet session shows no results or schedule (and sorts last, since its
 * cost would give them away); a card this table can't deal says so instead of "Due", and is never "Mastered": this
 * table can't show its mistakes. `open`: the hand types with a mistake still to fix, or undefined until they're read
 * (a graduated card then shows no badge).
 */
function CardsList({ cards, familyId, now, scope, open }: { cards: Card[]; familyId: string; now: number; scope: Required<ReviewScope>; open?: ReadonlySet<string> }) {
  if (!cards.length) return <p className="status-note">No cards yet. Every hand you play adds the category of its best hold as a card.</p>;
  const hidden = (card: Card) => scope.hidden.has(card.label);
  const rows = [...cards].sort((a, b) => Number(hidden(a)) - Number(hidden(b)) ||
    (hidden(a) ? a.label.localeCompare(b.label) : priority(b) - priority(a) || a.dueAt - b.dueAt));
  const hiddenCount = cards.filter(hidden).length;
  const badge = (card: Card) => {
    if (!scope.available.has(card.label) || !open && graduated(card)) return null;
    return open && mastered(card, open) ? <Badge tone="success">Mastered</Badge> : card.dueAt <= now && reviewable(card, scope) ? <Badge tone="warning">Due</Badge> : null;
  };
  const elsewhere = cards.some(card => !hidden(card) && !scope.available.has(card.label));
  return <>
    {hiddenCount > 0 && <p className="status-note train-hidden">{number(hiddenCount)} {hiddenCount === 1 ? "card holds hands" : "cards hold hands"} from an open session with quiet feedback. {hiddenCount === 1 ? "Its results show" : "Their results show"} here when you close it.</p>}
    <div className="table-scroll"><table className="ledger train-cards">
      <thead><tr><th>Best hold</th><th>Hands</th><th>Right</th><th>Next review</th><th><span className="visually-hidden">Status</span></th></tr></thead>
      <tbody>{rows.map(card => <tr key={card.id}>
        <td>{gradeLabel(card.label, familyId)}</td>
        <td>{number(handsSeen(card))}</td>
        {hidden(card) ? <><td>Hidden</td><td>After your quiet session</td><td /></> : <>
          <td>{number(card.alpha - 1)} of {number(handsSeen(card))}</td>
          <td>{scope.available.has(card.label) ? when(card.dueAt, now) : "Not on this table"}</td>
          <td>{badge(card)}</td>
        </>}
      </tr>)}</tbody>
    </table></div>
    {elsewhere && <p className="status-note">"Not on this table": that hold is never the best play on this pay table at this bet, so review it on a machine where it is.</p>}
  </>;
}

export function TrainPage({ machines, busy, run, onOpenRoom }: { machines: Machine[]; busy: boolean; run: Run; onOpenRoom: () => void }) {
  const [machineId, setMachineId] = useState(machines[0]?.id ?? "");
  const machine = machines.find(item => item.id === machineId) ?? machines[0];
  const tableInfo = useTrainingTable(machine?.paytableId, machine?.coins);
  const table = tableInfo?.table ?? null;
  const familyId = table?.familyId ?? null;
  const review = useReview(table);
  const [targets, setTargets] = useState<{ key: string; value?: Target[]; open?: ReadonlySet<string>; error?: string } | null>(null);
  const [gap, setGap] = useState(0.1);
  const now = Date.now();
  const targetsKey = machine ? `${machine.paytableId}:${machine.coins}` : "";

  // After the cards, so history is read once on opening; again as answers land and quiet sessions close.
  const targetsVersion = table && review ? review.version : tableInfo?.error ? "" : null;
  useLatestRead(machine && targetsVersion !== null ? `${targetsKey}:${targetsVersion}` : null, () =>
    trainingService.mistakes(machine!.paytableId, machine!.coins).then(
      ({ targets: value, open }) => () => setTargets({ key: targetsKey, value, open }),
      reason => () => setTargets({ key: targetsKey, error: errorMessage(reason) })));

  async function start(kind: "review" | "weakness" | "close_calls") {
    if (!machine) return;
    const ok = await run(() => trainingService.start({ machineId: machine.id, kind, closeCallPerCoin: gap }));
    if (ok) onOpenRoom();
  }
  async function startRoundB(input: RoundBStart) {
    if (!machine) return;
    const ok = await run(() => trainingService.start({ machineId: machine.id, ...input }));
    if (ok) onOpenRoom();
  }

  const heading = <div className="page-heading"><div><p className="eyebrow">TRAIN</p><h1>Practice what costs you most.</h1></div>
    <p className="heading-note">Reviews bring back what you're starting to forget; the trainers aim at your costliest mistakes.</p></div>;
  if (!machine) return <>{heading}<div className="empty-state"><div className="empty-mark" aria-hidden="true">T</div><h2>Add a machine first</h2>
    <p>Training plays Rapid Drill hands on one of your machines, so it uses that machine's game and pay table.</p><a className="btn" href="#/">Go to machines</a></div></>;

  const queue = review?.queue;
  const shownTargets = targets?.key === targetsKey ? targets : null;
  const tableName = findPaytable(machine.paytableId)?.name ?? machine.name;
  return <>
    {heading}
    <div className="train-bar">
      <label className="field train-machine"><span className="field-label">Machine</span>
        <select aria-label="Training machine" value={machine.id} onChange={event => setMachineId(event.target.value)}>
          {machines.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      <p className="muted">{tableName} · {machine.coins} {machine.coins === 1 ? "coin" : "coins"}</p>
    </div>

    <WhichTrainer />
    <div className="train-grid">
      <section className="panel panel-pad train-panel" aria-labelledby="review-title">
        <p className="eyebrow">TODAY'S REVIEW</p><h2 id="review-title">{!queue ? "…" : queue.due.length ? `${number(queue.due.length)} due now` : "Nothing due now"}</h2>
        {tableInfo?.error && <p className="status-note" role="alert">Couldn't read this table's categories: {tableInfo.error}</p>}
        {queue && <>
          <p className="train-copy">A review is {number(queue.length)} hands: the cards due now, costliest first, then cards coming due soon and holds you've rarely been dealt, with a few ordinary hands. Miss one and it comes back a few hands later.</p>
          <p className="train-copy train-counts">{[
            queue.dueToday > queue.due.length ? `${number(queue.dueToday - queue.due.length)} more due later today` : null,
            `${number(queue.comingDue)} coming due this week`,
            `${number(queue.rarelySeen)} ${queue.rarelySeen === 1 ? "hold" : "holds"} you've had fewer than ${RARE_HANDS} times`,
          ].filter(Boolean).join(" · ")}</p>
          <Button variant="gold" icon="play" disabled={busy} onClick={() => void start("review")}>Start review ({number(queue.length)} hands)</Button>
          {!queue.due.length && <p className="status-note">Nothing is due, so this review is cards coming due and holds you've rarely had. Right answers come back after days or weeks; mistakes in 10 minutes.</p>}
          <LengthSetting length={queue.length} run={run} />
        </>}
      </section>

      <section className="panel panel-pad train-panel" aria-labelledby="weakness-title">
        <p className="eyebrow">WEAKNESS TRAINER</p><h2 id="weakness-title">Your costliest mistakes</h2>
        <p className="train-copy">Hands where the wrong hold you tend to choose looks right: 70% from these pairs, 10% due reviews, 20% ordinary hands so you don't just learn the pattern. A pair leaves the list once you get {PAIR_FIXED_STREAK} of its hands right in a row; the list is re-read every {TARGETS_REFRESH_HANDS} hands.</p>
        {!shownTargets || (!shownTargets.value && !shownTargets.error) ? <p className="status-note">Reading your statistics…</p>
          : shownTargets.error ? <p className="status-note" role="alert">Couldn't read your statistics: {shownTargets.error}</p>
          : shownTargets.value!.length ? <ol className="weakness-list">{shownTargets.value!.map(target => {
            const names = pairNames(target, familyId ?? "");
            return <li key={`${target.bestLabel}\t${target.chosenLabel}`}>
              <strong>{names.best}</strong><span>your hold: {names.chosen} · {target.streak} of {PAIR_FIXED_STREAK} in a row</span></li>;
          })}</ol>
          : <p className="status-note">No costly mistakes on this table yet. Play some hands, or the trainer will mix reviews and ordinary hands.</p>}
        {!!review?.queue.hidden.size && <p className="status-note">Hands from your open session with quiet feedback join this list when you close it.</p>}
        <Button variant="gold" icon="play" disabled={busy} onClick={() => void start("weakness")}>Start Weakness Trainer</Button>
      </section>

      <section className="panel panel-pad train-panel" aria-labelledby="close-title">
        <p className="eyebrow">CLOSE CALLS</p><h2 id="close-title">When two holds are nearly equal</h2>
        <p className="train-copy">Only hands where the best two holds are within this much of each other. Smaller is harder.</p>
        <label className="field"><span className="field-label">Within {betShare(gap, 1, { digits: 0, long: true })} ({dollarsFor(gap * machine.coins, machine.denominationCents)})</span>
          <input aria-label="Close-call gap" type="range" min={0.01} max={0.5} step={0.01} value={gap} aria-valuetext={betShare(gap, 1, { digits: 0, long: true })} onChange={event => setGap(Number(event.target.value))} /></label>
        <Button variant="gold" icon="play" disabled={busy} onClick={() => void start("close_calls")}>Start Close Calls</Button>
      </section>

      <LadderPanel machine={machine} busy={busy} onStart={input => void startRoundB(input)} />
      <SwitcherPanel machine={machine} busy={busy} onStart={input => void startRoundB(input)} />
    </div>

    <section className="panel panel-pad cruise-panel" aria-labelledby="cards-title">
      <div className="panel-title"><div><p className="eyebrow">YOUR CARDS</p><h2 id="cards-title">Every best-hold category you've played</h2>
        <p>Most costly first. Mastered = under 2% mistakes over 30+ hands, and none left to fix on this table.</p></div></div>
      {review && table ? <CardsList cards={review.cards} familyId={table.familyId} now={now} scope={{ available: table.available, hidden: review.queue.hidden }} open={shownTargets?.open} />
        : <p className="status-note">{tableInfo?.error ? "Couldn't load your cards." : "Loading…"}</p>}
    </section>
  </>;
}
