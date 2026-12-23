import { useCallback, useEffect, useRef, useState } from "react";
import type { FeedbackMode, Session } from "@perfect-draw/shared";
import { sessionService } from "../services/sessions";
import { playService } from "../services/play";
import { trainingService } from "../services/training";
import { money } from "../components/UiHelpers";
import type { ConfirmOptions } from "../components/ConfirmDialog";
import type { ActionRunner } from "./useActionRunner";
import { useHoldTaps } from "./useHoldTaps";
import type { TapFailure } from "./useHoldTaps";
import { toast } from "../components/Toasts";

/**
 * Everything the session room can do. Play actions report failures inline on the table (with a retry of the last
 * action); session-level actions (switch, pause, resume, close) use the normal toast path. Hold taps don't set `busy`:
 * they show at once and save in the background (`useHoldTaps`), and Draw waits for them.
 */
export function useSessionActions({ runner, confirm, shownSession, onShowSession, onOpenRoom }: {
  runner: ActionRunner;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  shownSession: Session | undefined;
  /** Show a specific session in the room (null shows the active one). */
  onShowSession: (id: string | null) => void;
  onOpenRoom: () => void;
}) {
  const { run, isBusy } = runner;
  const [playError, setPlayError] = useState("");
  const retryRef = useRef<(() => Promise<unknown>) | null>(null);
  const shownSessionId = shownSession?.id, shownIdRef = useRef(shownSessionId);
  shownIdRef.current = shownSessionId;

  useEffect(() => { setPlayError(""); retryRef.current = null; }, [shownSessionId]);

  const runPlay = useCallback(async (action: () => Promise<unknown>, remember = true) => {
    if (isBusy()) return false;
    if (remember) retryRef.current = action;
    setPlayError("");
    return run(action, { onError: setPlayError });
  }, [run, isBusy]);

  const reportTap = useCallback((session: Session, failure: TapFailure | null) => {
    if (shownIdRef.current !== session.id) { if (failure) toast.error(failure.message); return; }
    if (failure) retryRef.current = failure.retry;
    setPlayError(failure?.message ?? "");
  }, []);
  const holds = useHoldTaps(shownSession, reportTap);

  const activate = useCallback(async (id: string) => {
    onShowSession(null);
    await run(async () => { await sessionService.activate(id); onOpenRoom(); });
  }, [run, onShowSession, onOpenRoom]);

  const changeStatus = useCallback(async (action: "pause" | "resume" | "close", session: Session) => {
    if (action === "close") {
      const { hands, netCents, errors } = session.summary;
      const ok = await confirm({
        title: "Close this session?", icon: "door", confirmLabel: "Close session",
        body: <>
          <dl className="confirm-summary">
            <div><dt>Hands</dt><dd>{hands.toLocaleString()}</dd></div>
            {session.mode === "free_play" && <div><dt>Net</dt><dd className={netCents < 0 ? "negative" : "positive"}>{money(netCents)}</dd></div>}
            <div><dt>Mistakes</dt><dd>{errors.toLocaleString()}</dd></div>
          </dl>
          <p>You'll get the full session report, and it stays in your history.</p>
        </>,
      });
      if (!ok) return;
    }
    const fn = action === "pause" ? sessionService.pause : action === "resume" ? sessionService.resume : sessionService.close;
    await run(async () => {
      await fn(session.id);
      if (action === "close") onShowSession(session.id);
    });
  }, [run, confirm, onShowSession]);

  return {
    /** The shown session with every hold tap in it, saved or not. */
    session: holds.session,
    playError,
    activate,
    pause: (session: Session) => void changeStatus("pause", session),
    resume: (session: Session) => void changeStatus("resume", session),
    close: (session: Session) => void changeStatus("close", session),
    retryPlay: () => { const retry = retryRef.current; if (retry) void runPlay(retry, false); },
    // Ignored while another action runs: once Draw is pressed, the hold is final.
    toggleHeld: (session: Session, index: number) => { if (!isBusy()) holds.toggle(session, 1 << index).catch(() => {}); },
    setHeldMask: (session: Session, heldMask: number) => void runPlay(() =>
      sessionService.applyAction(session.id, { type: "hold", heldMask, handId: session.state.handId })),
    deal: (session: Session) => void runPlay(() => playService.deal(session.id, session.state.handId)),
    /** From a new ladder line's lesson straight to its first hand; `seen` false (it couldn't be loaded) doesn't count it as read. */
    practice: (session: Session, seen: boolean) => runPlay(async () => {
      if (seen) await trainingService.lessonRead(session.id, session.training!.ladder!.step);
      await playService.deal(session.id, session.state.handId);
    }),
    setBet: (session: Session, coins: number) => void runPlay(() => sessionService.applyAction(session.id, { type: "bet", coins })),
    /** Like a machine's BET MAX: five credits per line, then deal. */
    betMax: (session: Session) => void runPlay(async () => {
      await sessionService.applyAction(session.id, { type: "bet", coins: 5 });
      await playService.deal(session.id, session.state.handId);
    }),
    submit: (session: Session, confirmMistake = false) => {
      const handId = session.state.handId;
      if (handId) void runPlay(async () => {
        const { mask, saved } = holds.settle();
        await saved;
        await playService.submit(session.id, handId, confirmMistake, mask);
      });
    },
    setFeedback: (session: Session, feedbackMode: FeedbackMode) => void runPlay(() =>
      sessionService.applyAction(session.id, { type: "feedback", feedbackMode })),
    setHighlightDealtWin: (session: Session, on: boolean) => void runPlay(() =>
      sessionService.applyAction(session.id, { type: "highlightDealtWin", on })),
  };
}
