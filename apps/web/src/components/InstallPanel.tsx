/*
 * "Use it like an app": how to put Perfect Draw on a phone's Home Screen (docs/20-IPHONE-PLAN.md). On an iPhone or iPad
 * it leads with Safari's steps; once installed it says so. Each install keeps its own data.
 */

/** An iPhone or iPad (iPadOS reports itself as a Mac with touch). */
export function isAppleMobile(agent = typeof navigator === "undefined" ? "" : navigator.userAgent) {
  return /iPhone|iPad|iPod/.test(agent) || (typeof navigator !== "undefined" && navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
/** Opened from the Home Screen (or as an installed app) rather than a browser tab. */
export function isInstalled() {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function InstallPanel() {
  const apple = isAppleMobile(), installed = isInstalled();
  return <section className="note-card install-panel" aria-labelledby="install-heading">
    <p className="eyebrow">ON YOUR PHONE</p>
    <h3 id="install-heading">{installed ? "You're using the app from your Home Screen." : "Use it like an app"}</h3>
    {!installed && <>
      <p>{apple ? "On this iPhone:" : "On an iPhone:"} open this page in <strong>Safari</strong>, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. It opens full screen with its own icon and works offline.</p>
      {!apple && <p>On Android, in Chrome: the ⋮ menu, then <strong>Install app</strong>. On a computer: the install icon in the address bar.</p>}
    </>}
    <p>Each phone keeps its own data. To move it, use <strong>Export backup</strong> on one and <strong>Import backup</strong> on the other.</p>
  </section>;
}
