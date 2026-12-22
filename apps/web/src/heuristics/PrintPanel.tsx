import { useEffect, useRef, useState } from "react";
import { liveQuery } from "dexie";
import type { Machine } from "@perfect-draw/shared";
import { Button, ChoiceChips } from "../components/ui";
import { errorMessage } from "../hooks/useActionRunner";
import { db } from "../data/db";
import type { Paper } from "../print/strategy-pdf";
import { PRINT_TIERS, printService } from "../services/print";
import { signal } from "../diagnostics";
import { downloadFile, prefersShareSheet, shareableFile, shareFile } from "../services/save-file";
import { useStrategyChart } from "../state/strategy-chart";
import { chartFiguresText } from "../training/chart-text";
import { engineClient } from "../worker/client";
import type { AnalysisSummary, LadderTier } from "../worker/engine-api";
import { loadPart } from "../updates";

/** Letter paper where it's the usual size; A4 everywhere else. */
export function defaultPaper(language = typeof navigator === "undefined" ? "en-US" : navigator.language): Paper {
  try {
    const region = new Intl.Locale(language).maximize().region ?? "";
    return ["US", "CA", "MX", "PH", "PR", "CL", "CO", "VE", "GT", "CR", "PA", "DO", "SV", "NI", "HN"].includes(region) ? "letter" : "a4";
  } catch { return "a4"; }
}

/** A table's charts, for their figures: null until there are some. Never computes them (about 20 s), but looks again when another screen or a PDF has. */
function useCharts(paytableId: string) {
  const [value, setValue] = useState<{ paytableId: string; analysis: AnalysisSummary } | null>(null);
  useEffect(() => {
    let done = false;
    const saved = liveQuery(() => db.records("analyses").toCollection().primaryKeys()).subscribe(() => {
      if (done) return;
      engineClient().readyCharts(paytableId).then(analysis => {
        if (done || !analysis) return;
        done = true; setValue({ paytableId, analysis });
      }, () => { /* the choice and the PDF work without the figures */ });
    });
    return () => { done = true; saved.unsubscribe(); };
  }, [paytableId]);
  return value?.paytableId === paytableId ? value.analysis : null;
}

/**
 * The printable strategy (docs/18-PRINTABLE-STRATEGY-PLAN.md): one PDF with the chart at a tier and the machine's
 * heuristic cards on full pages, then a wallet card. Built here in the browser; pdf-lib loads only when asked for.
 */
export function PrintPanel({ machine, cardCount, busy }: { machine: Machine; cardCount: number; busy: boolean }) {
  const [tier, setTier] = useStrategyChart();
  const [paper, setPaper] = useState<Paper>(() => defaultPaper());
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const charts = useCharts(machine.paytableId);
  const list = charts?.strategyLists.find(item => item.tier === tier);
  // On a phone the PDF goes to the share sheet, which needs its own tap once the file is made.
  const [ready, setReady] = useState<File | null>(null);
  // A PDF belongs to the machine, chart and paper it was made for. Changing any of them drops a PDF waiting to be
  // shared and any build still running, so the file shared always matches the choices on screen.
  // Each build, and each change of choices, takes a new number; a build whose number is no longer current is dropped.
  const selection = `${machine.id}\n${tier}\n${paper}`;
  const shown = useRef(selection), latest = useRef(0);
  useEffect(() => {
    if (shown.current === selection) return;
    shown.current = selection; latest.current++;
    setReady(null); setResult(null); setWorking(false);
  }, [selection]);
  const download = async () => {
    const build = ++latest.current;
    const stale = () => latest.current !== build;
    setWorking(true); setResult(null); setReady(null);
    try {
      const { content, filename } = await printService.strategy(machine.id, tier);
      const { buildStrategyPdf } = await loadPart("The PDF maker", () => import("../print/strategy-pdf"));
      const { bytes, layout } = await buildStrategyPdf(content, paper);
      if (stale()) { signal("print:build-dropped"); return; }
      const contents = `${layout.fullPages} ${layout.fullPages === 1 ? "page" : "pages"} and a wallet card of ${layout.wallet.panels} panels`;
      const file = shareableFile(bytes as BlobPart, filename, "application/pdf");
      if (file) { setReady(file); setResult({ ok: true, text: `Your PDF is ready: ${contents}.` }); }
      else { downloadFile(bytes as BlobPart, filename, "application/pdf"); setResult({ ok: true, text: `Saved ${filename}: ${contents}.` }); }
    } catch (reason) {
      if (stale()) { signal("print:build-dropped"); return; }
      setResult({ ok: false, text: `Couldn't make the PDF: ${errorMessage(reason)}` });
    }
    finally { if (!stale()) setWorking(false); }
  };
  const share = async () => {
    if (!ready) return;
    try { if (await shareFile(ready)) setReady(null); }
    catch (reason) { setResult({ ok: false, text: `Couldn't share the PDF: ${errorMessage(reason)}` }); }
  };
  return <section className="panel panel-pad print-panel" aria-labelledby="print-title">
    <p className="eyebrow">PRINT</p><h2 id="print-title">Take your strategy with you</h2>
    <p className="train-copy">One PDF: the chart for this pay table at max bet{cardCount ? <>, your {cardCount} heuristic {cardCount === 1 ? "card" : "cards"}</> : null} on full pages, then a wallet card to cut out and fold. Check a casino's house rules before using a strategy card at the table.</p>
    <ChoiceChips label="Chart" value={tier} onChange={(value: LadderTier) => setTier(value)}
      choices={PRINT_TIERS.map(item => ({ value: item, label: item, hint: item === "Beginner" ? "The fewest lines" : item === "Intermediate" ? "More lines, closer to perfect play" : "The closest to perfect play" }))} />
    {charts && list && <p className="status-note">{chartFiguresText({ lineCount: list.lines.length, returnPct: list.returnPct, optimalReturnPct: charts.returnPct })}</p>}
    <div className="train-actions">
      <label className="field print-paper"><span className="field-label">Paper</span>
        <select aria-label="Paper" value={paper} onChange={event => setPaper(event.target.value as Paper)}>
          <option value="letter">Letter</option><option value="a4">A4</option>
        </select></label>
      <Button variant="gold" icon="download" loading={working} loadingLabel="Making your PDF…" disabled={busy} onClick={() => void download()}>{prefersShareSheet() ? "Make PDF" : "Download PDF"}</Button>
      {ready && <Button variant="secondary" icon="upload" onClick={() => void share()}>Save or share the PDF</Button>}
    </div>
    {working && <p className="status-note" role="status">A table's first chart takes a few seconds (longer for a pay table you entered yourself).</p>}
    {result && <p className={result.ok ? "status-note" : "explain-error"} role={result.ok ? "status" : "alert"}>{result.text}</p>}
  </section>;
}
