import { useMemo } from "react";
import { PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import type { Session } from "@perfect-draw/shared";
import { handPaytableId } from "../services/bet";
import { useStrategyChart } from "../state/strategy-chart";
import { chartRuleText } from "./chart-rule";
import { useReadyCharts } from "./ready-charts";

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
