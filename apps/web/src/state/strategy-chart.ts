import { toast } from "../components/Toasts";
import { errorMessage } from "../hooks/useActionRunner";
import type { LadderTier } from "../worker/engine-api";
import { chooseStrategyChart, useAppStore } from "./app-store";

const choose = (chart: LadderTier) => {
  chooseStrategyChart(chart).catch(reason => toast.error(`Couldn't save your chart: ${errorMessage(reason)}`));
};
/**
 * The player's strategy chart and how to change it. One choice, saved with the profile (it travels with backups) and
 * used everywhere a chart is: a screen never keeps its own.
 */
export function useStrategyChart() {
  return [useAppStore(state => state.strategyChart), choose] as const;
}
