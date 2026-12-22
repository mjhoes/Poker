import { useEffect, useState } from "react";
import { ENGINE_VERSION, standardVariant } from "@perfect-draw/engine";
import type { StrategyList } from "@perfect-draw/engine";
import { analysisKey, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { loadPrecomputedCharts, memoryCharts } from "@perfect-draw/precomputed";
import { db } from "../data/db";

type Charts = readonly StrategyList[];
/** Charts by pay table, for as long as the app is open. A table's id is the hash of its pays, so they can't go stale. */
const known = new Map<string, Charts>();
const loading = new Map<string, Promise<Charts | null>>();
/** Tables whose charts were looked for and not found: looked for again at the next miss, but no longer waited for. */
const missing = new Set<string>();

/**
 * A table's three charts to memorize, if there are any yet, else null. They're read here on the page: a built-in table's
 * from its own small file, a table entered by hand from the figures saved with its analysis. The engine is never asked
 * (the next deal may need it), nothing is computed and nothing is saved.
 */
export function readyCharts(paytableId: string): Promise<Charts | null> {
  const ready = known.get(paytableId);
  if (ready) return Promise.resolve(ready);
  let work = loading.get(paytableId);
  if (!work) {
    work = (PAY_TABLE_LIBRARY.some(table => table.id === paytableId)
      ? loadPrecomputedCharts(paytableId, { fetch: (input: RequestInfo | URL) => fetch(input) }) : savedCharts(paytableId))
      .catch(() => null)
      .then(charts => {
        loading.delete(paytableId);
        if (charts) { known.set(paytableId, charts); missing.delete(paytableId); } else missing.add(paytableId);
        return charts;
      });
    loading.set(paytableId, work);
  }
  return work;
}
async function savedCharts(paytableId: string): Promise<Charts | null> {
  const table = await db.records("paytables").get(paytableId);
  if (!table || table.deletedAt != null) return null;
  // The row holds its hand-by-hand analysis (10 MB) as a Blob, which stays unread.
  const row = await db.records("analyses").get(analysisKey(table.familyId, standardVariant.valueVector(table, 5, {}), 5));
  return row?.engineVersion === ENGINE_VERSION ? memoryCharts(row.strategyLists as StrategyList[]) : null;
}

/** `readyCharts` for a component: undefined while they're on their way, null when there are none or no table is given. */
export function useReadyCharts(paytableId: string | null): Charts | null | undefined {
  const [, arrived] = useState(0);
  useEffect(() => {
    if (!paytableId || known.has(paytableId)) return;
    let current = true;
    void readyCharts(paytableId).then(() => { if (current) arrived(count => count + 1); });
    return () => { current = false; };
  }, [paytableId]);
  if (!paytableId) return null;
  return known.get(paytableId) ?? (missing.has(paytableId) ? null : undefined);
}
