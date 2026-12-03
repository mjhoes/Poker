import type { DealTarget } from "./engine-api";
import {
  analyzeContext, analyzeGame, analyzeHandFast, categoryDistribution, clearSubsetCache, computeStatistics,
  clearTrainingCache, generateHand, getCanonicalHands, getTrainingContext, registerTrainingAnalysis, scoreHeuristic, standardVariant,
  suggestExceptions,
} from "@perfect-draw/engine";
import type { ContextDecision, GameAnalysis, Hand, HandAnalysis, HoldSelector, RuleAST } from "@perfect-draw/engine";
import { analysisKey } from "@perfect-draw/paytables";
import { decisionSchema, recordSchemas, statsQuerySchema } from "@perfect-draw/shared";
import type { StatsQuery, StatsReportView } from "@perfect-draw/shared";
import { db, live, requireRecord } from "../data/db";
import { bestHoldDiffers } from "./strategy-difference";

type PairTarget = { correct: string; confusedWith: string };

/** Derived short-coin analyses need no strategy induction or incompatible asset-schema changes. */
export class StatsEngine {
  private readonly games = new Map<string, GameAnalysis>();
  constructor(
    private readonly loadLibrary: (paytableId: string) => Promise<GameAnalysis>,
    private readonly prepareFamily: (family: string) => void = () => clearSubsetCache(),
  ) {}
  async game(paytableId: string, coins: number) {
    if (!Number.isInteger(coins) || coins < 1 || coins > 5) throw new Error("Choose 1–5 coins.");
    const table = await requireRecord("paytables", paytableId);
    const vector = standardVariant.valueVector(table, coins, {});
    const key = analysisKey(table.familyId, vector, coins);
    const cached = this.games.get(key);
    if (cached) return { key, analysis: cached };
    let analysis: GameAnalysis;
    if (coins === 5) {
      try { analysis = await this.loadLibrary(paytableId); }
      catch {
        // Exact local recomputation is available even for an unopened table offline.
        this.prepareFamily(table.familyId);
        analysis = analyzeGame(table.familyId, vector, undefined, { betCoins: coins });
      }
    } else {
      this.prepareFamily(table.familyId);
      analysis = analyzeGame(table.familyId, vector, undefined, { betCoins: coins });
    }
    if (analysisKey(analysis.familyId, analysis.valueVector, analysis.betCoins) !== key) throw new Error("Statistics analysis does not match the selected bet.");
    this.games.set(key, analysis);
    while (this.games.size > 2) {
      const oldest = this.games.keys().next().value!;
      this.games.delete(oldest); clearTrainingCache(oldest);
    }
    return { key, analysis };
  }
  async report(input: StatsQuery): Promise<StatsReportView> {
    const query = statsQuerySchema.parse(input);
    const { key, analysis } = await this.game(query.paytableId, query.coins);
    const now = Date.now(), until = Math.min(now, query.until ?? now);
    // One read transaction cannot observe the delete and aggregate halves of a rollup separately.
    // Every recent decision (any table) is read for context timing: the previous hand, and changes of pay table.
    const [allDecisions, sessions, archived] = await db.transaction("r", [db.records("decisions"), db.records("sessions"), db.records("dailyAggregates")], () => Promise.all([
      db.records("decisions").toArray(),
      db.records("sessions").toArray(),
      db.records("dailyAggregates").where("paytableId").equals(query.paytableId).toArray(),
    ]));
    const decisions = allDecisions.filter(row => row.paytableId === query.paytableId);
    // In-scope decisions and their canonical category: a saved label keeps the original card order's tie choice, so
    // grouping by it would change context's difficulty adjustment. Other decisions only give timing.
    const canonicalLabels = new Map<string, string>();
    const sessionMap = new Map(sessions.filter(live).map(row => [row.id, row]));
    let excludedIncompatible = 0, undenominatedArchived = 0;
    const denominations = new Set<number>();
    const observations = [];
    for (const raw of decisions) {
      if (!live(raw) || raw.createdAt < (query.since ?? 0) || raw.createdAt > until) continue;
      const decision = decisionSchema.parse(raw);
      const session = sessionMap.get(decision.sessionId);
      // A session can mix bets; each decision records the coins it was played at.
      if (!session || decision.coins !== query.coins ||
        (query.mode !== "all" && session.mode !== query.mode)) continue;
      if (decision.variantKind !== "standard" || decision.analysisKey !== key || decision.coins !== query.coins) { excludedIncompatible++; continue; }
      denominations.add(decision.denominationCents);
      if (query.denominationCents !== undefined && decision.denominationCents !== query.denominationCents) continue;
      const canonical = analysis.perHand.get(decision.canonicalHandId);
      if (!canonical) throw new Error("A saved decision is absent from the selected game analysis.");
      canonicalLabels.set(decision.id, canonical.bestLabel);
      observations.push({
        bestLabel: canonical.bestLabel, chosenLabel: decision.chosenLabel, evLoss: decision.evLoss,
        createdAt: decision.createdAt, isCorrection: decision.isCorrection,
      });
    }
    const aggregates = [];
    for (const raw of archived) {
      if (!live(raw) || raw.coins !== query.coins || (query.mode !== "all" && raw.mode !== query.mode) ||
        raw.lastAt < (query.since ?? 0) || raw.firstAt > until) continue;
      const row = recordSchemas.dailyAggregates.parse(raw);
      if (row.analysisKey !== key) { excludedIncompatible += row.n + row.excludedCorrections; continue; }
      if (row.firstAt < (query.since ?? 0) || row.lastAt > until) throw new Error("Archived history can only be filtered by whole local days in its saved timezone. Widen the date range.");
      if (row.denominationCents === undefined) undenominatedArchived += row.n;
      else denominations.add(row.denominationCents);
      // A denomination filter cannot include archived buckets whose denomination was never recorded.
      if (query.denominationCents !== undefined && row.denominationCents !== query.denominationCents) continue;
      aggregates.push(row);
    }
    const context: ContextDecision[] = [];
    for (const row of allDecisions) {
      const session = sessionMap.get(row.sessionId);
      if (!live(row) || !session) continue;
      context.push({
        sessionId: row.sessionId, paytableId: row.paytableId, createdAt: row.createdAt, bestLabel: canonicalLabels.get(row.id) ?? row.bestLabel, evLoss: row.evLoss,
        decisionMs: row.decisionMs, handIndexInSession: row.handIndexInSession, priorOutcome: row.priorOutcome,
        firstAnswer: !row.isCorrection && (row.attemptIndex ?? 0) === 0, mode: session.mode === "free_play" ? "free_play" : "drill",
        switcherSession: session.training?.kind === "switcher", inScope: canonicalLabels.has(row.id),
      });
    }
    return {
      ...computeStatistics(observations, categoryDistribution(analysis), now, { timeZone: query.timeZone, aggregates }), excludedIncompatible,
      denominations: [...denominations].sort((a, b) => a - b), undenominatedArchived, context: analyzeContext(context),
    };
  }
  private readonly bestLabels = new Map<string, string[]>();
  /**
   * The categories that are a best hold somewhere on this table at this bet. Review cards are kept per game family, and
   * a category that is best on one table of a family need not be on another: only these can be dealt here.
   */
  async trainableLabels(paytableId: string, coins: number) {
    const { key, analysis } = await this.game(paytableId, coins);
    let labels = this.bestLabels.get(key);
    if (!labels) {
      labels = [...new Set([...analysis.perHand.values()].map(row => row.bestLabel))].sort();
      this.bestLabels.set(key, labels);
    }
    return labels;
  }
  private readonly catalogs = new Map<string, { label: string; frequency: number; meanGap: number }[]>();
  /**
   * Today's review: each category that is a best hold on this table at this bet, how often (its share of all deals),
   * and what a mistake on it costs on average (the gap to the second-best hold, credits per coin bet).
   */
  async labelCatalog(paytableId: string, coins: number) {
    const { key, analysis } = await this.game(paytableId, coins);
    let catalog = this.catalogs.get(key);
    if (!catalog) {
      const rows = new Map<string, { weight: number; gap: number }>();
      let total = 0;
      for (const row of analysis.perHand.values()) {
        const entry = rows.get(row.bestLabel) ?? { weight: 0, gap: 0 };
        entry.weight += row.weight; entry.gap += row.weight * Math.max(0, row.ev - row.secondEv);
        rows.set(row.bestLabel, entry); total += row.weight;
      }
      catalog = [...rows].map(([label, entry]) => ({ label, frequency: entry.weight / total, meanGap: entry.gap / entry.weight / coins }))
        .sort((a, b) => a.label.localeCompare(b.label));
      this.catalogs.set(key, catalog);
    }
    return catalog;
  }
  private readonly pairHandsCache = new Map<string, boolean>();
  /**
   * Which hands belong to a confusion pair (right hold, the hold chosen instead), by their canonical analysis: those
   * where that hold is best and the other is the runner-up, or, where the table has no such deal, any hand where that
   * hold is best. Labels match exactly or by their base before "|".
   */
  private async pairMatcher(paytableId: string, coins: number) {
    const { key, analysis } = await this.game(paytableId, coins);
    const matches = (label: string, target: string) => label === target || label.split("|")[0] === target;
    const pairHands = (pair: PairTarget) => {
      const cacheKey = JSON.stringify([key, pair.correct, pair.confusedWith]);
      let found = this.pairHandsCache.get(cacheKey);
      if (found === undefined) {
        found = false;
        for (const row of analysis.perHand.values()) if (matches(row.bestLabel, pair.correct) && matches(row.secondLabel, pair.confusedWith)) { found = true; break; }
        this.pairHandsCache.set(cacheKey, found);
      }
      return found;
    };
    return {
      key, analysis,
      /** A hand with these canonical labels is one of the pair's hands. */
      eligible: (labels: { bestLabel: string; secondLabel: string }, pair: PairTarget) =>
        matches(labels.bestLabel, pair.correct) && (!pairHands(pair) || matches(labels.secondLabel, pair.confusedWith)),
    };
  }
  /**
   * The Weakness Trainer: for each confusion pair, how many of its hands in a row you've answered right, newest first,
   * up to `limit`. Counts every first answer on this table at this bet (any session, any reason it was dealt; never a
   * correction), from raw history and the first answers retention archived (pairHistory). Any mistake ends the run.
   */
  async pairStreaks(paytableId: string, coins: number, pairs: PairTarget[], limit: number) {
    const { key, analysis, eligible } = await this.pairMatcher(paytableId, coins);
    const streaks = pairs.map(() => 0), open = new Set(pairs.map((_, index) => index));
    const take = (labels: { bestLabel: string; secondLabel: string }, ok: boolean) => {
      for (const index of [...open]) {
        if (!eligible(labels, pairs[index])) continue;
        if (!ok || ++streaks[index] >= limit) open.delete(index);
      }
    };
    // Newest first, stopping once every run is settled. Retention deletes every raw decision it archives, so raw
    // history is all newer than pairHistory: the archive carries on where raw history ends.
    await db.transaction("r", [db.records("decisions"), db.records("pairHistory")], async () => {
      if (open.size) await db.records("decisions").orderBy("createdAt").reverse().until(() => !open.size, true).each(row => {
        if (row.paytableId !== paytableId || !live(row) || row.coins !== coins || row.analysisKey !== key || row.isCorrection || (row.attemptIndex ?? 0) !== 0) return;
        const labels = analysis.perHand.get(row.canonicalHandId);
        if (labels) take(labels, row.evLoss <= 1e-9);
      });
      if (!open.size) return;
      const archived: { at: number; ok: boolean; labels: { bestLabel: string; secondLabel: string } }[] = [];
      for (const row of await db.records("pairHistory").where("paytableId").equals(paytableId).toArray()) {
        if (live(row) && row.coins === coins && row.analysisKey === key) for (const entry of row.recent) archived.push({ ...entry, labels: row });
      }
      for (const answer of archived.sort((a, b) => b.at - a.at)) { if (!open.size) break; take(answer.labels, answer.ok); }
    });
    return streaks;
  }
  /** Which of these confusion pairs a hand (by its canonical id) belongs to: its first answer updates each one's run. */
  async pairHits(paytableId: string, coins: number, canonicalHandId: number, pairs: PairTarget[]) {
    const { analysis, eligible } = await this.pairMatcher(paytableId, coins);
    const labels = analysis.perHand.get(canonicalHandId);
    return pairs.map(pair => !!labels && eligible(labels, pair));
  }
  /**
   * A hand for adaptive training: the target's confused pair, else its categories, else any real hand, always within
   * the close-call gap when one is asked for (a gap no hand meets is an error). A `strict` target (a review card) never
   * falls back to an unrelated hand: answering one would update another card and leave the review due.
   */
  async prepareDeal(paytableId: string, coins: number, target: DealTarget): Promise<HandAnalysis> {
    const { key, analysis } = await this.game(paytableId, coins);
    registerTrainingAnalysis(key, analysis);
    const gap = target.closeCallMaxGap;
    const attempts: Parameters<typeof generateHand>[0][] = [
      ...(target.pairs?.length ? [{ analysisKey: key, targetPairs: target.pairs, closeCallMaxGap: gap }] : []),
      ...(target.labels?.length ? [{ analysisKey: key, targetLabels: target.labels, closeCallMaxGap: gap }] : []),
      ...(target.strict ? [] : [{ analysisKey: key, closeCallMaxGap: gap }]),
    ];
    let lastError: unknown;
    for (const options of attempts) {
      try {
        const drill = generateHand({ ...options, sampling: "real" });
        this.prepareFamily(analysis.familyId);
        return analyzeHandFast(drill.hand, analysis.valueVector, analysis.familyId);
      } catch (error) { lastError = error; }
    }
    if (target.strict) throw new Error("This card's category isn't a best hold on this table at this bet.");
    throw lastError instanceof Error ? lastError : new Error("No hand fits this training plan.");
  }
  /**
   * Deal IDs where two tables' best holds differ: no hold is optimal under both. Shares the Strategy Difference check,
   * which re-solves tied deals exactly (three or more holds can tie).
   */
  private readonly differing = new Map<string, number[]>();
  private canonicalHands?: Map<number, Hand>;
  private async differIds(paytableId: string, other: string, coins: number) {
    const a = await this.game(paytableId, coins), b = await this.game(other, coins);
    if (a.analysis.familyId !== b.analysis.familyId) throw new Error("The Pay Table Switcher compares tables of the same game.");
    const cacheKey = `${a.key}|${b.key}`;
    let ids = this.differing.get(cacheKey);
    if (!ids) {
      this.canonicalHands ??= new Map(getCanonicalHands().map(hand => [hand.id, hand.hand]));
      this.prepareFamily(a.analysis.familyId); // tied deals are re-solved
      ids = [];
      for (const id of a.analysis.perHand.keys()) if (bestHoldDiffers(id, a.analysis, b.analysis, this.canonicalHands)) ids.push(id);
      this.differing.set(cacheKey, ids);
    }
    return ids;
  }
  /** The share of real deals (%) whose best hold differs between this table and each other one, at this bet. */
  async switcherDiffer(paytableId: string, others: readonly string[], coins: number) {
    const result: { paytableId: string; differPct: number }[] = [];
    for (const other of others) {
      const ids = await this.differIds(paytableId, other, coins);
      const { analysis } = await this.game(paytableId, coins);
      result.push({ paytableId: other, differPct: ids.reduce((sum, id) => sum + analysis.perHand.get(id)!.weight, 0) * 100 / 2598960 });
    }
    return result;
  }
  /** A Pay Table Switcher round's hand on its first table: one whose best hold differs on another table, or any. */
  async switcherDeal(paytableId: string, others: readonly string[], coins: number, differ: boolean): Promise<HandAnalysis> {
    const union = new Set<number>();
    // One table pair at a time: only two full analyses are kept in memory.
    if (differ) for (const other of others) for (const id of await this.differIds(paytableId, other, coins)) union.add(id);
    const ids = [...union];
    const { key, analysis } = await this.game(paytableId, coins);
    registerTrainingAnalysis(key, analysis);
    const drill = generateHand({ analysisKey: key, onlyIds: ids.length ? ids : undefined, sampling: "real" });
    this.prepareFamily(analysis.familyId);
    return analyzeHandFast(drill.hand, analysis.valueVector, analysis.familyId);
  }
  /** A table at a bet ready for heuristic scoring: its analysis registered for the engine. */
  private async heuristicKey(paytableId: string, coins: number) {
    const { key, analysis } = await this.game(paytableId, coins);
    registerTrainingAnalysis(key, analysis);
    this.prepareFamily(analysis.familyId);
    return key;
  }
  /** The hold categories a heuristic can name on this table (every category that can be held, best or not). */
  async heuristicCategories(paytableId: string, coins: number) {
    const key = await this.heuristicKey(paytableId, coins);
    return [...new Set(getTrainingContext(key).getData().names[1].map(name => name.split("|")[0]))].sort();
  }
  async scoreHeuristic(paytableId: string, coins: number, rule: RuleAST) {
    return scoreHeuristic(rule, await this.heuristicKey(paytableId, coins));
  }
  async suggestHeuristic(paytableId: string, coins: number, prefer: HoldSelector, over: HoldSelector) {
    return suggestExceptions({ prefer, over }, await this.heuristicKey(paytableId, coins));
  }
  async validateTraining(paytableId: string, coins: number, label: string) {
    const { key } = await this.game(paytableId, coins);
    if (!(await this.trainableLabels(paytableId, coins)).includes(label)) throw new Error("No hands have this optimal category at the selected bet.");
    return key;
  }
  async prepareTarget(paytableId: string, coins: number, label: string, expectedKey: string): Promise<HandAnalysis> {
    const { key, analysis } = await this.game(paytableId, coins);
    if (key !== expectedKey) throw new Error("This training focus does not match the session's saved table.");
    registerTrainingAnalysis(key, analysis);
    const drill = generateHand({ analysisKey: key, targetLabels: [label], sampling: "real" });
    this.prepareFamily(analysis.familyId);
    return analyzeHandFast(drill.hand, analysis.valueVector, analysis.familyId);
  }
}
