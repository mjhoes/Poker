import { useCallback, useEffect, useReducer, useRef } from "react";
import type { Session } from "@perfect-draw/shared";
import { sessionService } from "../services/sessions";
import { errorMessage } from "./useActionRunner";

/** The taps on one hand that the store doesn't show yet. */
type Taps = {
  handId: string | null;
  /** What the player sees held. */
  mask: number;
  /** Being saved, oldest first. */
  saving: { cards: number; saved: Promise<unknown> }[];
  /** Cards whose tap couldn't be saved, for the retry. */
  failed: number;
  /** `updatedAt` of the last tap saved: a session at least that new includes it. */
  savedAt: number;
};
export type TapFailure = { message: string; retry: () => Promise<unknown> };

const tapsAhead = (all: Map<string, Taps>, session: Session) => {
  const taps = all.get(session.id);
  return taps && session.state.phase === "holding" && taps.handId === session.state.handId
    && (taps.saving.length > 0 || session.updatedAt < taps.savedAt) ? taps : null;
};

/**
 * Hold taps show at once and are saved in the background, so a slow save never drops or undoes one. Each is saved
 * as a toggle of whatever the hand holds by then. Its write is opened during the tap, and IndexedDB runs overlapping
 * writes in the order they were opened, so no queue is needed. `report` gets a failure, or null when a tap clears it.
 */
export function useHoldTaps(stored: Session | undefined, report: (session: Session, failure: TapFailure | null) => void) {
  const all = useRef(new Map<string, Taps>()).current;
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const ahead = stored && tapsAhead(all, stored);
  // A changed hold clears a warning, here as in the saved hand.
  const session = stored && ahead ? { ...stored, state: { ...stored.state, heldMask: ahead.mask, warning: null } } : stored;
  const latest = useRef(stored);
  latest.current = stored;
  useEffect(() => { if (stored && !tapsAhead(all, stored)) all.delete(stored.id); }, [all, stored]);

  const toggle = useCallback((session: Session, cards: number): Promise<unknown> => {
    const { handId } = session.state;
    // A retry comes with the session as it looked when the tap failed; start from the current one.
    const now = latest.current?.id === session.id ? latest.current : session;
    const taps = tapsAhead(all, now) ?? { handId, mask: now.state.heldMask, saving: [], failed: 0, savedAt: 0 };
    all.set(session.id, taps);
    taps.mask ^= cards;
    taps.failed &= ~cards;
    const done = () => { taps.saving = taps.saving.filter(other => other !== save); redraw(); };
    const save = { cards, saved: sessionService.applyAction(session.id, { type: "toggleHold", cards, handId }).then(next => {
      done();
      // Another tab may have changed this hand's hold too: start from what was saved, then the later taps.
      taps.mask = taps.saving.reduce((mask, later) => mask ^ later.cards, next.state.heldMask);
      taps.savedAt = next.updatedAt;
    }, reason => {
      done();
      taps.mask ^= cards;
      taps.failed ^= cards;
      report(session, { message: errorMessage(reason), retry: () => toggle(session, taps.failed) });
      throw reason;
    }) };
    taps.saving.push(save);
    if (!taps.failed) report(session, null);
    redraw();
    return save.saved;
  }, [all, report]);

  /** The hold on screen now, and a promise that it is saved (rejected if one of its taps couldn't be). */
  const settle = useCallback(() => {
    const taps = latest.current && tapsAhead(all, latest.current);
    return { mask: taps?.mask ?? latest.current?.state.heldMask, saved: Promise.all(taps?.saving.map(save => save.saved) ?? []) };
  }, [all]);

  return { session, toggle, settle };
}
