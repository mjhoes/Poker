/** The running build, for checking a Home Screen install against what's merged: "BUILD 623766f · DEC 19, 2026, 6:04 PM". */
export function buildLabel(commit: string, time: string, locale?: string): string {
  if (!time) return `BUILD ${commit} · DEV SERVER`;
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return `BUILD ${commit}`;
  const when = date.toLocaleString(locale, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `BUILD ${commit} · ${when.toUpperCase()}`;
}

export function BuildStamp() {
  return <div className="app-version" title={__BUILD_TIME__ || undefined}>{buildLabel(__BUILD_COMMIT__, __BUILD_TIME__)}</div>;
}
