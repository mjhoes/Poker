import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { ChartLineExample } from "@perfect-draw/engine";
import type { Session } from "@perfect-draw/shared";
import { ChartTerms } from "../components/ChartTerms";
import { Button, Disclosure } from "../components/ui";
import type { Run } from "../hooks/useActionRunner";
import { CardFace } from "../table/CardFace";
import { cardName, maskIndexes, shortCard } from "../table/cards";
import { gradeLabel } from "../table/hold-names";
import { trainingService } from "../services/training";
import type { LadderChart } from "../worker/engine-api";
import { chartLineStart, chartLineText } from "./chart-text";
import { holdValueText, lineValueText } from "./hold-values";
import { FullLadder } from "./LadderLines";
import { ladderNewest, lessonDue } from "./plans";
import { useLessonContent } from "./useTraining";

/*
 * The Strategy Ladder's lesson (docs/16-ADAPTIVE-TRAINING-ROUND-B.md): a new line's rule, an example hand and what the
 * line beats, on the table before its first hand. It isn't a hand: nothing is graded, counted or bet.
 */

/** How long a button that just took another's place waits: a double tap was meant for the one before. */
const SETTLE_MS = 400;

/** How much lower "Check answer" is than "Deal hand": what to do with the hand is said above it. */
const CHECK_BELOW_DEAL = 80;
/**
 * Scrolls only as far as it takes to have the cards, and with room the button under them, between the header and the screen's
 * bottom. The lesson is longer than the table, so where its button was can be past the cards, above all on a phone held sideways.
 */
function showTable() {
  const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
  const cards = box(".hand-zone .hand-cards"), deal = box("[data-play-action='deal']"), button = box("[data-play-action]");
  if (!cards) return;
  const above = cards.top - (box(".app-header")?.bottom ?? 0) - 12, below = Math.max(cards.bottom, button ? button.bottom + (deal ? CHECK_BELOW_DEAL : 0) : 0) + 12 - window.innerHeight;
  const by = above < 0 ? above : Math.min(above, Math.max(0, below));
  if (by) window.scrollBy({ top: by, behavior: "instant" });
}

/**
 * The lesson on the table: whether it shows, and what opens and closes it. It opens by itself while there's no hand on the
 * table; after the hand that unlocked a line, that hand's result stays until the player goes on (`next`). A new line's lesson
 * leads straight to its first hand (`practice`); one opened again leads back to what was on the table.
 */
export function useLadderLesson(session: Session | undefined, run: Run, busy: boolean, practice: (session: Session, seen: boolean) => Promise<boolean>) {
  const ladder = session?.training?.ladder;
  const newest = ladder ? ladderNewest(ladder) : null;
  const between = !!session && session.status === "active" && !(session.state.phase === "holding" && session.state.handId);
  const due = between && !!ladder && lessonDue(ladder) !== null;
  // What the player chose lasts until another hand is dealt, also in another tab: then it no longer fits what's on the table.
  const key = `${session?.id}:${ladder?.step}:${session?.state.handId}`;
  const [choice, setChoice] = useState<{ key: string; to: "learn" | "again" | "deal" } | null>(null);
  const chosen = choice?.key === key ? choice.to : null;
  // While its hand is on the way the lesson stays, although it's saved as read by then: the finished hand under it isn't shown again.
  const dealing = between && chosen === "deal";
  const open = dealing || between && newest !== null && (due ? chosen === "learn" || !session.state.handId : chosen === "again");
  const view = open ? "lesson" : due ? "next" : "table";
  const [settledView, setSettledView] = useState("table");
  const settling = view !== settledView;
  useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => setSettledView(view), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [view, settling]);
  const read = useRef(false);
  useLayoutEffect(() => { if (!open && read.current) { read.current = false; showTable(); } }, [open]);
  // The lesson's button goes away with it, so the keyboard moves on to the table's, once that can be pressed.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) wasOpen.current = true;
    else if (wasOpen.current && !settling && !busy) {
      wasOpen.current = false;
      if (document.activeElement === document.body) document.querySelector<HTMLElement>("[data-play-action]")?.focus({ preventScroll: true });
    }
  }, [open, settling, busy]);
  return {
    line: newest, open, settling, dealing,
    /** The newest line's lesson hasn't been read yet: its button deals the first hand. */
    due: due || dealing,
    /** The next tap opens the lesson of a line just unlocked, instead of dealing. */
    next: view === "next",
    /** Opens the newest line's lesson, first or again; null while a hand is in play (it would help answer it). */
    show: between && newest !== null ? () => { if (!settling) setChoice({ key, to: due ? "learn" : "again" }); } : null,
    /** Goes on from the lesson, as read; `seen` false (it couldn't be loaded) goes on without saving that. */
    done: (seen: boolean) => {
      if (settling) return;
      read.current = true;
      if (due) {
        setChoice({ key, to: "deal" });
        // Without a hand: the lesson again if it still has to be read, else the table, with what went wrong.
        void practice(session!, seen).then(dealt => { if (!dealt) setChoice({ key, to: "learn" }); });
        return;
      }
      setChoice(null);
      if (seen) void run(() => trainingService.lessonRead(session!.id, ladder!.step));
    },
  };
}
export type LessonControl = ReturnType<typeof useLadderLesson>;

/** The line in the chart's words. A long one opens cut short, with the example's hold in it, so the example stays in view on a phone. */
function Rule({ line, familyId, example }: { line: LadderChart["lines"][number]; familyId: string; example?: string }) {
  const [all, setAll] = useState(false);
  const start = all ? null : chartLineStart(line, familyId, example);
  return <p className="lesson-rule">
    <strong>{start === null ? chartLineText(line, familyId) : start}</strong>
    {start !== null && <> <button type="button" className="link-button" onClick={() => setAll(true)}>Show all {line.alternatives!.length} holds</button></>}
  </p>;
}

/** When to play the line: the chart is read from the top, and a line with several holds from its first. */
function whenText(line: LadderChart["lines"][number], index: number) {
  const several = !!line.alternatives;
  if (index === 0) return several ? "The top line: hold the first of these your hand has." : "The top line: hold it whenever your hand has it.";
  const nothingAbove = `your hand has nothing from ${index === 1 ? "line 1" : `lines 1 to ${index}`}`;
  return /(^|_)DRAW5(\||$)/.test(line.label) ? `Do this when ${nothingAbove}.`
    : several ? `When ${nothingAbove}, hold the first of these it has.` : `Hold it when ${nothingAbove}.`;
}

/** What the line is worth when it's the right play, and each hold's own figures where it has several. */
function Worth({ line, coins, familyId }: { line: LadderChart["lines"][number]; coins: number; familyId: string }) {
  const text = lineValueText(line, coins);
  return text && <div className="lesson-worth">
    <p><strong>{text}</strong></p>
    {line.alternatives && <Disclosure summary="What each hold is worth">
      <ul>{line.alternatives.map((label, at) => {
        const value = line.values[at], shown = value && holdValueText(value, coins);
        return shown && <li key={label} className="ladder-hold"><span>{gradeLabel(label, familyId)}</span>{" "}
          <span className="ladder-value"><strong>{shown.typical}</strong>{shown.range && <>{" "}<small>{shown.range}</small></>}</span></li>;
      })}</ul>
      <p>Typical value, then the usual range (the middle 80% of hands).</p>
    </Disclosure>}
  </div>;
}

function Example({ example, index, familyId }: { example: ChartLineExample; index: number; familyId: string }) {
  const { hand, hold, beats } = example;
  const cards = (mask: number) => maskIndexes(mask).map(at => shortCard(hand[at])).join(" ");
  const name = (label: string) => gradeLabel(label, familyId);
  return <>
    <div className="hand-cards lesson-cards" role="img" aria-label={`Example hand: ${hand.map(cardName).join(", ")}. The chart holds ${maskIndexes(hold.mask).map(at => cardName(hand[at])).join(", ") || "no cards"}.`}>
      {hand.map((card, at) => <span key={card} className={`hand-card ${hold.mask & (1 << at) ? "held" : ""}`} style={{ "--i": at } as CSSProperties}>
        <span className="card-shell"><CardFace card={card} /></span>
        <span className="held-chip">{hold.mask & (1 << at) ? "HOLD" : ""}</span>
      </span>)}
    </div>
    <p className="lesson-beats">{beats
      ? <>Line {index + 1}, <strong>{name(hold.label)}</strong>, comes before line {beats.line + 1}, <strong>{name(beats.label)}</strong>{beats.mask ? ` (${cards(beats.mask)})` : ""}. This hand has both.</>
      : "The last line of the chart: this hand has nothing else on it."}</p>
  </>;
}

export function LadderLesson({ session, control, busy }: { session: Session; control: LessonControl; busy: boolean }) {
  const ladder = session.training!.ladder!, index = control.line!;
  const { chart, example, error, retry } = useLessonContent(session.machineSnapshot.paytableId, ladder.tier, index);
  const goOn = error ? "Go on without it" : control.due ? `Practice line ${index + 1}` : "Got it";
  const root = useRef<HTMLElement>(null), title = useRef<HTMLHeadingElement>(null);
  // The heading takes the focus of the button that opened the lesson, not the lesson's own button: another Enter then can't skip a
  // lesson not seen yet. After a hand, the page may be further down: start at the lesson's top.
  useEffect(() => {
    if (session.state.handId) root.current?.scrollIntoView({ block: "start", behavior: "instant" });
    if (session.state.handId || document.activeElement === document.body) title.current?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when it opens
  return <section ref={root} className="ladder-lesson" aria-labelledby="lesson-title">
    <h2 id="lesson-title" ref={title} tabIndex={-1}><span>Learn this line · {ladder.tier} chart</span> Line {index + 1}{chart ? ` of ${chart.lines.length}` : ""}</h2>
    {error ? <div className="play-error" role="alert">Couldn't load this lesson: {error}<br /><button type="button" className="text-button" onClick={retry}>Try again</button></div>
      : !chart ? <p className="lesson-when" role="status">Loading the lesson…</p>
      : <>
        <Rule key={index} line={chart.lines[index]} familyId={chart.familyId} example={example?.hold.label} />
        <p className="lesson-when">{whenText(chart.lines[index], index)}</p>
        {example && <Example example={example} index={index} familyId={chart.familyId} />}
        <Worth key={`worth ${index}`} line={chart.lines[index]} coins={chart.coins} familyId={chart.familyId} />
      </>}
    <Button variant="gold" icon={control.due ? "cards" : "check"} disabled={busy || control.settling || (!chart && !error)} loading={control.dealing} loadingLabel="Dealing…"
      onClick={() => control.done(!error)}>{goOn}</Button>
    <p className="keyboard-hint">Tab to {goOn}, then Enter</p>
    <FullLadder chart={chart} ladder={ladder} />
    {chart && <ChartTerms labels={[chart.lines[index].label]} familyId={chart.familyId} />}
  </section>;
}
