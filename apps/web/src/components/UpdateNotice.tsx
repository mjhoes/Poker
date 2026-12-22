import { applyUpdate, useUpdatePhase } from "../updates";

/** "Update now", in the header while a new version waits. The status region is always there, so what arrives in it is announced. */
export function UpdateNotice() {
  const phase = useUpdatePhase();
  return <div className="update-slot" role="status">
    {phase !== "current" && <div className="update-notice">
      <span className="update-text">New version ready</span>
      <button type="button" className="update-now" disabled={phase === "updating"} onClick={applyUpdate}>{phase === "updating" ? "Updating…" : "Update now"}</button>
    </div>}
  </div>;
}
