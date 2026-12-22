import { useSyncExternalStore } from "react";

/*
 * App updates. A new version is downloaded in the background and then waits: the running version keeps all of its own
 * files, so its engine, PDF code and pages go on working whatever has been deployed since. The header offers "Update
 * now"; left alone, the new version starts the next time the app is fully closed and opened. The page never reloads
 * without that tap. Registered here rather than with VitePWA's own client, which reloads every open tab when one updates.
 */
type Phase = "current" | "ready" | "updating";
let phase: Phase = "current";
const listeners = new Set<() => void>();
function setPhase(next: Phase) { phase = next; listeners.forEach(listener => listener()); }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useUpdatePhase = () => useSyncExternalStore(subscribe, () => phase, () => phase);

let container: ServiceWorkerContainer | undefined;
let registration: ServiceWorkerRegistration | undefined;
let reload = () => {};
/** Another tab applied an update: this page still runs, but the files it hasn't loaded yet are gone. */
let replaced = false;
let checking: Promise<void> | undefined, checkedAt = 0;
/** Switching between apps or tabs is frequent; look for an update at most this often. */
const CHECK_EVERY_MS = 60_000;
/** The new version normally takes over at once; it can wait for the old one to finish a download. */
const TAKEOVER_MS = 10_000;

const offer = () => { if (phase === "current") setPhase("ready"); };

function watch(found: ServiceWorkerRegistration) {
  if (found === registration) return;
  registration = found;
  // Only a page that came from the installed version has something to update: a first visit's page is already current.
  const follow = () => {
    const next = found.installing;
    next?.addEventListener("statechange", () => { if (next.state === "installed" && container?.controller) offer(); });
  };
  if (found.waiting && container?.controller) offer();
  follow();
  found.addEventListener("updatefound", follow);
}

/** Installs the app for offline use if it isn't yet, and looks for a new version. Failing (offline) is normal: the next check tries again. */
export function checkForUpdate(): Promise<void> {
  const target = container;
  if (!target) return Promise.resolve();
  return checking ??= (async () => {
    const found = await target.register("/sw.js", { scope: "/" });
    watch(found);
    if (found.active) await found.update();
    checkedAt = Date.now();
  })().catch(() => undefined).finally(() => { checking = undefined; });
}

/** Started once, by the production app: the dev server has no service worker. Tests pass stand-ins. */
export function startUpdates(worker: ServiceWorkerContainer | undefined = navigator.serviceWorker, reloadPage = () => window.location.reload()) {
  if (!worker) return; // Not supported, or not a secure address: the app runs from the network and is always current.
  container = worker; reload = reloadPage;
  let controlled = !!worker.controller;
  worker.addEventListener("controllerchange", () => {
    if (phase === "updating") reload();
    else if (controlled) { replaced = true; offer(); }
    controlled = true; // the first install taking over the page it was opened from
  });
  // A Home Screen app is brought back far more often than it's launched.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - checkedAt >= CHECK_EVERY_MS) void checkForUpdate();
  });
  window.addEventListener("vite:preloadError", () => void checkForUpdate());
  // After loading, so the first install's downloads don't compete with the page.
  if (document.readyState === "complete") void checkForUpdate();
  else window.addEventListener("load", () => void checkForUpdate(), { once: true });
}

/** The tap on "Update now": the waiting version takes over, then this page (only) reloads into it. Play is already saved. */
export function applyUpdate() {
  if (phase === "updating") return;
  setPhase("updating");
  const waiting = registration?.waiting;
  if (!waiting) { reload(); return; } // Already running in another tab.
  waiting.postMessage({ type: "SKIP_WAITING" });
  setTimeout(reload, TAKEOVER_MS);
}

/** What to tell the player when `part` didn't load because a newer version replaced its files; null when that isn't why. */
export function updateNeeded(part: string): string | null {
  // The waiting version replaces nothing yet, but the server has only its files: that matters only when online.
  if (!replaced && navigator.onLine === false) return null;
  const downloading = phase === "current" && !!registration?.installing && !!container?.controller;
  if (phase === "current" && !downloading) return null;
  const press = document.querySelector("[aria-modal='true']") ? "Close this window, then press" : "Press";
  return `${part} needs the new version of Perfect Draw${downloading ? ", which is downloading" : ""}. ${press} Update now ${downloading ? "when it appears " : ""}at the top of the screen, then try again.`;
}

/** Loads code that's fetched on first use. A failure says what to do about it instead of naming a missing file. */
export async function loadPart<T>(part: string, load: () => Promise<T>): Promise<T> {
  try { return await load(); }
  catch (cause) {
    await Promise.race([checkForUpdate(), new Promise(resolve => setTimeout(resolve, 5000))]);
    throw new Error(updateNeeded(part) ?? `${part} couldn't be loaded. Check your connection and try again.`, { cause });
  }
}
