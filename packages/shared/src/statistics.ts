import { z } from "zod";
import { hash, timestamp, uuid } from "./records";
import type { HeldExtras, Session } from "./records";
import type { ConfusionStats, ContextReport, StatsReport } from "@perfect-draw/engine";
export type { StatsReport, CategoryStats, ConfusionStats, TrendStats, ContextReport, ContextFactor, ContextBucket, ContextFinding } from "@perfect-draw/engine";

export const statsQuerySchema = z.object({
  paytableId: hash, coins: z.number().int().min(1).max(5).default(5),
  since: timestamp.optional(), until: timestamp.optional(),
  mode: z.enum(["all", "free_play", "drill"]).default("all"),
  /** Only decisions made at this denomination; dollar figures are exact within one denomination. */
  denominationCents: z.number().int().positive().max(100000).optional(),
  timeZone: z.string().refine(value => { try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; } }, "Invalid timezone").default("UTC"),
}).refine(x => x.since === undefined || x.until === undefined || x.since <= x.until, "Start date must precede end date");
export type StatsQuery = z.input<typeof statsQuerySchema>;
/**
 * The engine report plus what the app needs to show dollars (denominations present in scope, and archived decisions
 * with none recorded), and when mistakes happen (`context`: from decisions not yet archived, which keep their context).
 * On a confusion pair, `extras`: the extra cards held in its mistakes. `savedAs`: where holds tie for best, the other
 * best holds its mistakes were saved (and counted on Train's cards) under; also only from decisions not yet archived.
 */
export type StatsReportView = Omit<StatsReport, "confusion"> & {
  confusion: (ConfusionStats & { extras?: HeldExtras; savedAs?: string[] })[];
  denominations: number[]; undenominatedArchived: number; context: ContextReport;
};
export const trainingFocusSchema = z.object({ label: z.string().min(1).max(250), analysisKey: hash });
export const statsTrainingSchema = z.object({ machineId: uuid, label: z.string().min(1).max(250) });
export interface StatsService {
  report(input: StatsQuery): Promise<StatsReportView>;
  train(input: z.input<typeof statsTrainingSchema>): Promise<Session>;
}
