import { aggregateStatistics, gradeDecision, localDay, pairHands } from "@perfect-draw/engine";
import type { ConfusionPair, GameAnalysis, StatsObservation } from "@perfect-draw/engine";
import { decisionSchema, newId, pairHistoryId, recordSchemas, sessionSchema } from "@perfect-draw/shared";
import type { HeldExtras, Records } from "@perfect-draw/shared";
import { db, live, stamp } from "../data/db";
import { extrasOf, joinExtras } from "./held-extras";

export const RAW_DECISION_RETENTION_DAYS = 90;
/**
 * First answers kept for each confusion pair (per table, bet and analysis) when raw history is archived: enough for its
 * run of right answers up to the Weakness Trainer's PAIR_FIXED_STREAK.
 */
export const PAIR_HISTORY_KEEP = 10;
type PairEntry = { at: number; ok: boolean };
const newestFirst = (entries: PairEntry[]) => entries.sort((a, b) => b.at - a.at).slice(0, PAIR_HISTORY_KEEP);
export async function countDecisions() {
  return db.transaction("r", [db.records("decisions"), db.records("dailyAggregates")], async () => {
    const [raw, archived] = await Promise.all([db.records("decisions").count(), db.records("dailyAggregates").toArray()]);
    return raw + archived.reduce((sum, row) => sum + row.n + row.excludedCorrections, 0);
  });
}
/** Resolve analyses outside the transaction; all aggregate writes and raw deletion
 * commit together. A failed/changed snapshot leaves every raw record intact. */
export async function rollupDecisions(timeZone: string,
  resolve: (table: string, coins: number) => Promise<{ key: string; analysis: GameAnalysis }>, now = Date.now()) {
  localDay(now, timeZone);
  const raw = await db.records("decisions").where("createdAt").below(now - RAW_DECISION_RETENTION_DAYS * 86_400_000).toArray();
  if (!raw.length) return 0;
  const sessions = new Map((await db.records("sessions").toArray()).map(row => [row.id, sessionSchema.parse(row)]));
  // Grouped by table, bet and analysis (each loaded once), then by mode and denomination.
  const scopes = new Map<string, Map<string, Records["decisions"][]>>();
  for (const row of raw.filter(live)) {
    const decision = decisionSchema.parse(row), session = sessions.get(decision.sessionId);
    if (!session || !live(session)) continue;
    if (decision.variantKind !== "standard") throw new Error("Unsupported historical variant; raw history has been retained.");
    const scope = JSON.stringify([decision.paytableId, decision.coins, decision.analysisKey]), key = JSON.stringify([session.mode, decision.denominationCents]);
    const groups = scopes.get(scope) ?? new Map<string, Records["decisions"][]>(); scopes.set(scope, groups);
    const group = groups.get(key) ?? []; group.push(decision); groups.set(key, group);
  }
  const prepared: Records["dailyAggregates"][] = [];
  const pairs = new Map<string, Omit<Records["pairHistory"], "id" | "updatedAt" | "deletedAt">>();
  for (const groups of scopes.values()) {
    const [{ paytableId, coins, analysisKey }] = groups.values().next().value!;
    const { key, analysis } = await resolve(paytableId, coins);
    if (key !== analysisKey) throw new Error("Historical engine version cannot be safely summarized; raw history has been retained.");
    const answers: (PairEntry & { hand: number })[] = [], missed = new Map<string, ConfusionPair>();
    const miss = (correct: string, confusedWith: string) => missed.set(JSON.stringify([correct, confusedWith]), { correct, confusedWith });
    for (const group of groups.values()) {
      const first = group[0], session = sessions.get(first.sessionId)!;
      const ranges = new Map<string, { firstAt: number; lastAt: number; extras: HeldExtras }>();
      const observations: StatsObservation[] = group.map(decision => {
        const canonical = analysis.perHand.get(decision.canonicalHandId);
        if (!canonical) throw new Error("Historical canonical hand is missing; raw history has been retained.");
        if (!decision.isCorrection && (decision.attemptIndex ?? 0) === 0) {
          const ok = decision.evLoss <= 1e-9;
          answers.push({ at: decision.createdAt, ok, hand: decision.canonicalHandId });
          if (!ok) miss(canonical.bestLabel, decision.chosenLabel);
        }
        const bucket = JSON.stringify([localDay(decision.createdAt, timeZone), canonical.bestLabel, decision.chosenLabel]);
        const range = ranges.get(bucket);
        const mistake = { ...decision, bestLabel: canonical.bestLabel, bestMask: canonical.bestMask };
        const extras = joinExtras(range?.extras ?? [], !decision.isCorrection && decision.evLoss > 1e-9 ? extrasOf(mistake) : []);
        ranges.set(bucket, { extras, firstAt: Math.min(range?.firstAt ?? decision.createdAt, decision.createdAt), lastAt: Math.max(range?.lastAt ?? decision.createdAt, decision.createdAt) });
        return { bestLabel: canonical.bestLabel, chosenLabel: decision.chosenLabel, evLoss: decision.evLoss, createdAt: decision.createdAt, isCorrection: decision.isCorrection };
      });
      for (const stats of aggregateStatistics(observations, timeZone)) {
        const bucketKey = JSON.stringify([stats.day, first.paytableId, first.coins, first.variantKind, stats.bestLabel, stats.chosenLabel, key, session.mode, timeZone, first.denominationCents]);
        prepared.push(recordSchemas.dailyAggregates.parse({
          id: newId(), ...stamp(), ...stats, bucketKey, timeZone, paytableId: first.paytableId,
          analysisKey: key, coins: first.coins, variantKind: first.variantKind, mode: session.mode, denominationCents: first.denominationCents,
          ...ranges.get(JSON.stringify([stats.day, stats.bestLabel, stats.chosenLabel])),
        }));
      }
    }
    // Each pair missed so far, in this batch or one archived before, keeps the answers to its own hands. A pair first
    // missed later needs none of these: that mistake ends its run before a run gets this far back.
    for (const row of await db.records("dailyAggregates").where("paytableId").equals(paytableId).toArray()) {
      if (live(row) && row.coins === coins && row.analysisKey === key && row.errors > 0) miss(row.bestLabel, row.chosenLabel);
    }
    const hands = pairHands(analysis);
    for (const pair of missed.values()) {
      const recent = answers.filter(answer => hands.includes(answer.hand, pair)).map(({ at, ok }) => ({ at, ok }));
      const row = { paytableId, coins, analysisKey: key, bestLabel: pair.correct, secondLabel: pair.confusedWith, kind: "confusion" as const, recent };
      if (recent.length) pairs.set(pairHistoryId(row), row);
    }
  }
  await db.transaction("rw", [db.records("dailyAggregates"), db.records("decisions"), db.records("sessions"), db.records("pairHistory")], async () => {
    const current = await db.records("decisions").bulkGet(raw.map(row => row.id));
    if (current.some((row, i) => JSON.stringify(row) !== JSON.stringify(raw[i]))) throw new Error("History changed during retention; retry. No records were deleted.");
    for (const id of new Set(raw.map(row => row.sessionId))) {
      const before = sessions.get(id), after = await db.records("sessions").get(id);
      if (!before || !after || before.mode !== after.mode || before.machineSnapshot.coins !== after.machineSnapshot.coins || live(before) !== live(after)) throw new Error("Session terms changed during retention; retry.");
      const primary = raw.find(row => row.id === after.state.handId);
      if (primary && after.state.phase === "holding" && !after.state.primaryGrade) {
        if (!after.state.analysis) throw new Error("Pending round analysis is missing; raw history has been retained.");
        await db.records("sessions").put({ ...after, state: { ...after.state, primaryGrade: gradeDecision(after.state.analysis, primary.chosenMask, after.mode === "drill" ? 1 : after.machineSnapshot.lines) } });
      }
    }
    for (const row of prepared) {
      const previous = await db.records("dailyAggregates").where("bucketKey").equals(row.bucketKey).first();
      if (!previous) await db.records("dailyAggregates").add(row);
      else {
        const combined = { ...row, id: previous.id, firstAt: Math.min(row.firstAt, previous.firstAt), lastAt: Math.max(row.lastAt, previous.lastAt),
          // An archive from before extras were kept leaves its pair's extras unknown, unless it holds no mistakes.
          extras: joinExtras(row.extras, previous.errors ? previous.extras : previous.extras ?? []) };
        for (const field of ["n", "errors", "evLostTotal", "weightedN", "weightedErrors", "weightedEvLost", "excludedCorrections"] as const) combined[field] += previous[field];
        await db.records("dailyAggregates").put(recordSchemas.dailyAggregates.parse(combined));
      }
    }
    // The Weakness Trainer's pair runs survive archiving: each pair keeps its newest first answers.
    for (const [id, pair] of pairs) {
      const previous = await db.records("pairHistory").get(id);
      const recent = newestFirst([...pair.recent, ...(previous && live(previous) ? previous.recent : [])]);
      await db.records("pairHistory").put(recordSchemas.pairHistory.parse({ ...pair, id, ...stamp(), recent }));
    }
    await db.records("decisions").bulkDelete(raw.map(row => row.id));
  });
  return raw.length;
}
