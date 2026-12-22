import { applyUpdate, useUpdatePhase } from "../updates";

/** "Update now", in the header while a new version waits. The slot is always there, so its arrival is announced. */
export function UpdateNotice() {
  const phase = useUpdatePhase();
  return <div className="update-slot" aria-live="polite">
    {phase !== "current" && <div className="update-notice" role="status">
      <span className="update-text">New version ready</span>
      <button type="button" className="update-now" disabled={phase === "updating"} onClick={applyUpdate}>{phase === "updating" ? "Updating…" : "Update now"}</button>
    </div>}
  </div>;
}
