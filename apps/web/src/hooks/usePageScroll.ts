import { useLayoutEffect } from "react";
import { parseHash } from "./useRoute";

const STORED = "perfect-draw:places";
/** Where the player was on each history entry they left, by the id kept in that entry's state. */
const places: Record<string, { view: string; y: number }> = (() => {
  try { return JSON.parse(sessionStorage.getItem(STORED) ?? "{}"); } catch { return {}; }
})();
/** The id of the history entry on screen, given to it the first time it's shown. */
function entryId(): string {
  const state = history.state as { entry?: string } | null;
  if (state?.entry) return state.entry;
  const id = Math.random().toString(36).slice(2);
  history.replaceState({ ...state, entry: id }, "");
  return id;
}
let entry = entryId();
let shown: string | null = null;
let holding: { y: number; stop: () => void } | null = null;
/** Until the player goes anywhere after a reload, whose place is the browser's to restore. */
let reloaded = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
/** Whether the page is back where the player left it, after Back, Forward or a reload: a section link must not move it then. */
export const isReturning = () => reloaded || holding !== null;

// "instant" because the stylesheet makes plain scrolling smooth.
const jump = (y: number) => window.scrollTo({ top: y, behavior: "instant" });

/**
 * Goes to `y` and keeps the page there while its data loads: a page still too short waits at its end, and each change
 * of height is followed before it's painted. The player's first tap, key or scroll ends it for good.
 */
function hold(y: number) {
  let at = 0, end = 0;
  const pageEnd = () => document.documentElement.scrollHeight - window.innerHeight;
  const place = () => { jump(y); at = window.scrollY; end = pageEnd(); };
  const stop = () => {
    holding = null;
    heights.disconnect();
    for (const type of ["pointerdown", "wheel", "keydown"]) window.removeEventListener(type, stop, true);
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
  };
  // Scrolling with none of those (a scroll bar, VoiceOver) shows as a move while the page's height stayed the same. When
  // the height changed, the browser moved it: it keeps what's on screen in place, or the page got shorter.
  const onScroll = () => { if (pageEnd() === end && Math.abs(window.scrollY - at) > 2) stop(); };
  // A phone turned, or its toolbar coming or going, changes where the page ends without the page growing.
  const onResize = () => { at = window.scrollY; end = pageEnd(); };
  const heights = new ResizeObserver(place);
  holding = { y, stop };
  place();
  heights.observe(document.body);
  for (const type of ["pointerdown", "wheel", "keydown"]) window.addEventListener(type, stop, { capture: true, passive: true });
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);
}

/**
 * A new view opens at the top; Back and Forward return to where the player left it. `view` names what fills the page
 * (null while the app loads): more than the route, because a session's report replaces the table without a new address.
 */
export function usePageScroll(view: string | null) {
  useLayoutEffect(() => {
    // popstate comes before hashchange, so the page being left is still on screen.
    const onLeave = () => {
      if (shown !== null) places[entry] = { view: shown, y: holding?.y ?? window.scrollY };
      holding?.stop();
      reloaded = false;
      entry = entryId();
    };
    // A link to the page already open goes to its top, as tapping the current tab does in iPhone apps.
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
      if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const to = parseHash(link.hash);
      if (!to.search && to.route === parseHash(window.location.hash).route) window.scrollTo({ top: 0 });
    };
    // A reload is left to the browser. Hidden is the last thing a phone reports before it may drop the page.
    const onVisibility = () => {
      const hidden = document.visibilityState === "hidden";
      history.scrollRestoration = hidden ? "auto" : "manual";
      if (hidden) try { sessionStorage.setItem(STORED, JSON.stringify(places)); } catch { /* Back then opens pages at the top. */ }
    };
    window.addEventListener("popstate", onLeave);
    window.addEventListener("click", onClick);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("popstate", onLeave);
      window.removeEventListener("click", onClick);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useLayoutEffect(() => {
    if (view === null || view === shown) return;
    const first = shown === null, place = places[entry];
    shown = view;
    delete places[entry]; // Used once: opening the same report again from its list is a new visit.
    holding?.stop();
    history.scrollRestoration = "manual";
    if (first) return;
    if (place?.view === view) hold(place.y);
    else jump(0);
  }, [view]);
}
