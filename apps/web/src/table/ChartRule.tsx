import { useEffect, useMemo, useState } from "react";
import { PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import type { StrategyList } from "@perfect-draw/engine";
import type { Session } from "@perfect-draw/shared";
import { handPaytableId } from "../services/bet";
import { useStrategyChart } from "../state/strategy-chart";
import { engineClient } from "../worker/client";
import { chartRuleText } from "./chart-rule";

/** Charts by pay table, for as long as the app is open. A table's id is the hash of its pays, so they can't go stale. */
const known = new Map<string, readonly StrategyList[]>();

/**
 * A table's charts, if they're ready: undefined while finding out, null when there are none (nothing is computed; that
 * takes about 20 s) or they can't be read. Only the first miss on a table waits for them: they stay here afterwards.
 */
function useReadyCharts(paytableId: string | null) {
  const [found, setFound] = useState<{ paytableId: string; charts: readonly StrategyList[] | null } | null>(null);
  useEffect(() => {
    if (!paytableId || known.has(paytableId)) return;
    let current = true;
    engineClient().readyMemoryCharts(paytableId).catch(() => null).then(charts => {
      if (charts) known.set(paytableId, charts);
      if (current) setFound({ paytableId, charts });
    });
    return () => { current = false; };
  }, [paytableId]);
  if (!paytableId) return null;
  return known.get(paytableId) ?? (found?.paytableId === paytableId ? found.charts : undefined);
}

/**
 * The strategy chart's rule for a missed hand (`chartRuleText`): the player's own chart, or the ladder's in a Strategy
 * Ladder. Charts are for a 5-coin bet, so with any other bet there's no rule. It is worked out here from the hand on
 * screen, so it can't belong to another one, and once a table's charts are known it shows together with the verdict.
 */
export function ChartRule({ grade, session }: { grade: { chosenMask: number }; session: Session }) {
  const { analysis, handCoins } = session.state;
  const [chosen] = useStrategyChart();
  const tier = session.training?.ladder?.tier ?? chosen;
  const paytableId = handPaytableId(session);
  const applies = (handCoins ?? session.machineSnapshot.coins) === 5 && analysis?.hand.length === 5;
  const charts = useReadyCharts(applies ? paytableId : null);
  const text = useMemo(() => {
    if (!charts || !analysis) return null;
    try {
      return chartRuleText({ hand: analysis.hand, familyId: analysis.familyId, results: analysis.results, best: analysis.best, held: grade.chosenMask,
        charts, tier, ...tier !== chosen ? { chartName: `the ladder's ${tier} chart` } : {} });
    } catch { return null; } // The verdict stands without it.
  }, [analysis, grade.chosenMask, charts, tier, chosen]);
  if (!applies || charts === null || charts && !text) return null;
  // Its own live region, so a rule that arrives after the verdict is read alone. A built-in table's rule is on its way: keep its room.
  const coming = !charts && PAY_TABLE_LIBRARY.some(table => table.id === paytableId);
  return <p className={`chart-rule ${coming ? "is-coming" : ""}`} aria-live="polite">{text}</p>;
}
