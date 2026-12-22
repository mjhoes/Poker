import { liveQuery } from "dexie";
import { create } from "zustand";
import { profileSchema } from "@perfect-draw/shared";
import type { Machine, Paytable, RecentHand, Session, Wallet } from "@perfect-draw/shared";
import { db, initializeDatabase } from "../data/db";
import { machineService } from "../services/machines";
import { walletService } from "../services/wallets";
import { preferencesService } from "../services/preferences";
import { sessionService } from "../services/sessions";
import { paytableService } from "../services/paytables";
import { requestPersistentStorage } from "../services/storage";
import type { StorageStatus } from "../services/storage";
import { countDecisions, RAW_DECISION_RETENTION_DAYS } from "../services/retention";
import { engineClient } from "../worker/client";
import type { LadderTier } from "../worker/engine-api";

export interface AppState {
  ready: boolean; error: string | null; machines: Machine[]; wallets: Wallet[];
  /** Custom (hand-entered) pay tables; the built-in library is static and not stored here. */
  paytables: Paytable[];
  retentionError: string | null;
  sessions: Record<string, Session>; activeSessionId: string | null;
  storageStatus: StorageStatus; decisionCount: number; backupDue: boolean; lastBackupAt: number | null;
  deckColors: "two" | "four";
  dealSpeed: "relaxed" | "normal" | "fast";
  fullBreakdown: boolean;
  /** The player's strategy chart (read and changed with `useStrategyChart`). */
  strategyChart: LadderTier;
  recentHands: RecentHand[];
}
export const useAppStore = create<AppState>(() => ({
  ready: false, error: null, machines: [], wallets: [], paytables: [], sessions: {}, activeSessionId: null,
  retentionError: null,
  storageStatus: "checking", decisionCount: 0, backupDue: false, lastBackupAt: null, deckColors: "two", dealSpeed: "normal", fullBreakdown: false, strategyChart: "Beginner", recentHands: [],
}));
const savedProfile = async () => profileSchema.parse(await db.records("profile").get("local"));
/*
 * A chart choice shows at once and is saved behind it: a PDF or ladder started right after the tap must use the new
 * chart. `chartChoices` and `chartSaves` (choices so far, and those still being saved) keep a database read that may
 * predate a choice from putting the previous chart back for a moment, which would drop that PDF.
 */
let chartChoices = 0, chartSaves = 0;
export async function chooseStrategyChart(strategyChart: LadderTier) {
  chartChoices++; chartSaves++;
  useAppStore.setState({ strategyChart });
  try { await preferencesService.setStrategyChart(strategyChart); }
  finally {
    chartSaves--;
    // What was saved is what stays, also when saving failed.
    const { prefs } = await savedProfile();
    if (!chartSaves) useAppStore.setState({ strategyChart: prefs.strategyChart });
  }
}
let started = false;
export async function startAppStore() {
  if (started) return;
  started = true;
  try {
    await initializeDatabase();
    // Wallet management never depends on Worker availability or lengthy analysis.
    void db.records("decisions").where("createdAt").below(Date.now() - RAW_DECISION_RETENTION_DAYS * 86_400_000).count()
      .then(count => count ? engineClient().rollupDecisions(Intl.DateTimeFormat().resolvedOptions().timeZone) : 0)
      .catch(error => useAppStore.setState({ retentionError: `History cleanup could not finish; raw decisions are safe. ${String(error)}` }));
    void requestPersistentStorage().then(storageStatus => useAppStore.setState({ storageStatus }));
    liveQuery(async () => {
      const choices = chartSaves ? null : chartChoices;
      const [machines, wallets, paytables, sessionRows, profile, decisionCount] = await Promise.all([
        machineService.list(), walletService.list(), paytableService.listCustom(), sessionService.list(),
        savedProfile(), countDecisions(),
      ]);
      const sessions = Object.fromEntries(sessionRows.map(x => [x.id, x]));
      const active = profile.prefs.activeSessionId;
      return { choices, state: {
        machines, wallets, paytables, sessions, activeSessionId: active && sessions[active] && sessions[active].status !== "closed" ? active : null,
        decisionCount, backupDue: decisionCount - profile.prefs.lastBackupDecisionCount >= 500,
        lastBackupAt: profile.prefs.lastBackupAt, deckColors: profile.prefs.deckColors, dealSpeed: profile.prefs.dealSpeed, fullBreakdown: profile.prefs.fullBreakdown, strategyChart: profile.prefs.strategyChart, recentHands: profile.prefs.recentHands, ready: true, error: null,
      } };
    }).subscribe({
      next: ({ choices, state }) => useAppStore.setState(previous => choices === chartChoices ? state : { ...state, strategyChart: previous.strategyChart }),
      error: error => useAppStore.setState({ error: String(error), ready: false }),
    });
  } catch (error) { useAppStore.setState({ error: `Local storage could not be opened: ${String(error)}` }); }
}
void startAppStore();
