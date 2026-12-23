import { rollupDecisions } from "../services/retention";
import { getCanonicalHands } from "@perfect-draw/engine";
import { expose } from "comlink";
import {
  analyzeGame, analyzeHand, analyzeHandFast, chartLineExample, chartLineIndex, chartLineValues, clearSubsetCache, clearTrainingCache, dealRound, ENGINE_VERSION, generateHand, generateStrategyList, ladderHand, registerTrainingAnalysis, resolveRound, standardVariant, STRATEGY_TIERS, strategyChoice,
} from "@perfect-draw/engine";
import { analysisKey, getLibraryPayTable, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { deserializeAnalysis, loadPrecomputedAnalysis, loadPrecomputedManifest, serializeAnalysis } from "@perfect-draw/precomputed";
import type { PrecomputedGameAnalysis } from "@perfect-draw/precomputed";
import type { ChartLineIndex, Hand, StrategyList } from "@perfect-draw/engine";
import { analysisSchema } from "@perfect-draw/shared";
import { db, stamp } from "../data/db";
import type { AcrossAnalysis, AnalysisSummary, EngineAPI, LadderTier } from "./engine-api";
import { StatsEngine } from "./stats-engine";
import { compareStrategies } from "./strategy-difference";
import { outcomesFrom, simulateRisk } from "./risk";
import { paytableService } from "../services/paytables";

const loaded = new Map<string, PrecomputedGameAnalysis>();

/**
 * Static analysis files are fetched with two retries on network errors (a dev proxy or a cold start can drop one), and
 * a final failure names the file instead of the browser's bare "Failed to fetch".
 */
async function fetchWithRetry(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let last: unknown;
  for (const wait of [0, 400, 1500]) {
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    try { return await fetch(input, init); } catch (error) { last = error; }
  }
  const reason = last instanceof Error ? last.message : String(last);
  throw new Error(`Couldn't download ${url.replace(/^.*?(analyses\/)/, "$1")} (${reason}).`);
}
const download = { fetch: fetchWithRetry as typeof fetch };
let solverFamily = "";
const warmed = new Set<string>();
function retain(key: string, analysis: PrecomputedGameAnalysis) {
  loaded.delete(key); loaded.set(key, analysis);
  registerTrainingAnalysis(key, analysis);
  // Keep multiple open sessions cheap on phones; the durable Dexie cache remains intact.
  while (loaded.size > 2) {
    const oldest = loaded.keys().next().value!;
    loaded.delete(oldest); clearTrainingCache(oldest);
  }
}
function prepareSolver(familyId: string) {
  if (solverFamily !== familyId) { clearSubsetCache(); solverFamily = familyId; }
}
function summary(analysis: PrecomputedGameAnalysis): AnalysisSummary {
  const { perHand: _hands, ...rest } = analysis;
  return { ...rest, key: analysisKey(analysis.familyId, analysis.valueVector, analysis.betCoins) };
}
async function cache(analysis: PrecomputedGameAnalysis, paytableId: string) {
  const value = summary(analysis);
  const payload = new Blob([JSON.stringify(serializeAnalysis(analysis, paytableId, [...analysis.strategyLists]))], { type: "application/json" });
  await db.records("analyses").put(analysisSchema.parse({
    ...value, ...stamp(), paytableId, variantKind: "standard", variantStateKey: "standard",
    perHandBlob: payload, computedAt: Date.now(),
  }));
  retain(value.key, analysis);
  return value;
}
/**
 * Return, variance and hit frequency for a table at a bet, and (when `withDistribution`) the chance of each final hand.
 * Saved figures and the built-in manifest are used when they have what's asked; otherwise the exact game is computed
 * here (seconds) and its figures saved on a custom table.
 */
async function tableFigures(paytableId: string, coins: number, withDistribution: boolean) {
  if (!Number.isInteger(coins) || coins < 1 || coins > 5) throw new Error("Choose 1–5 coins.");
  const row = await db.records("paytables").get(paytableId);
  const library = PAY_TABLE_LIBRARY.find(table => table.id === paytableId);
  const table = row ?? library;
  if (!table || row?.deletedAt != null) throw new Error("This pay table is no longer available.");
  const valueVector = standardVariant.valueVector(table, coins, {});
  const key = String(coins) as "1" | "2" | "3" | "4" | "5";
  const saved = row?.summaries?.[key] ?? (coins === 5 ? row?.computed : undefined);
  const base = { familyId: table.familyId, betCoins: coins, valueVector };
  if (saved?.engineVersion === ENGINE_VERSION && (!withDistribution || saved.rankProbs)) {
    return { ...base, returnPct: saved.returnPct, hitFreq: saved.hitFreq, variance: saved.variance, engineVersion: saved.engineVersion, rankProbs: saved.rankProbs, source: "saved" as const };
  }
  if (library && coins === 5) {
    try {
      const entry = (await loadPrecomputedManifest(download)).entries.find(item => item.paytableId === paytableId);
      if (entry) return { ...base, returnPct: entry.returnPct, hitFreq: entry.hitFreq, variance: entry.variance, engineVersion: ENGINE_VERSION, rankProbs: entry.rankProbs, source: "library" as const };
    } catch { /* Fall through to the exact local computation. */ }
  }
  prepareSolver(table.familyId);
  const analysis = analyzeGame(table.familyId, valueVector, undefined, { betCoins: coins });
  const figures = { returnPct: analysis.returnPct, hitFreq: analysis.hitFreq, variance: analysis.variance, engineVersion: ENGINE_VERSION, rankProbs: [...analysis.rankProbs] };
  // The computation takes seconds; this writes onto the record as it is then, never the copy read above.
  if (row) await paytableService.saveSummary(paytableId, coins, figures);
  return { ...base, ...figures, source: "computed" as const };
}

/** A table's chart for the Strategy Ladder, with which deals each line can practice (kept for the last few charts). */
const ladders = new Map<string, { list: StrategyList; index: ChartLineIndex; values: ReturnType<typeof chartLineValues> }>();
async function ladderFor(paytableId: string, tier: LadderTier) {
  const value = await api.loadAnalysis(paytableId);
  const analysis = loaded.get(value.key);
  if (!analysis) throw new Error("The strategy charts were unloaded. Try again.");
  registerTrainingAnalysis(value.key, analysis);
  const list = value.strategyLists.find(item => item.tier === tier);
  if (!list) throw new Error(`No ${tier} chart for this table.`);
  const cacheKey = `${value.key}:${tier}`;
  let entry = ladders.get(cacheKey);
  if (!entry) {
    prepareSolver(analysis.familyId);
    const index = chartLineIndex(list);
    entry = { list, index, values: chartLineValues(list, index) };
    ladders.set(cacheKey, entry);
    while (ladders.size > 3) ladders.delete(ladders.keys().next().value!);
  }
  return { key: value.key, value, analysis, ...entry };
}

/** Two screens can ask for a table's charts at once (the Rule Lab and the printed strategy do): the work is done once for both. */
function sharing<T>(work: (keyOrId: string) => Promise<T>) {
  const running = new Map<string, Promise<T>>();
  return (keyOrId: string) => {
    const current = running.get(keyOrId) ?? work(keyOrId).finally(() => running.delete(keyOrId));
    running.set(keyOrId, current);
    return current;
  };
}

/** A table's charts from memory, this device or the download; where there are none, how to compute them (about 20 s). */
const findCharts = sharing<AnalysisSummary | { compute: () => Promise<AnalysisSummary> }>(async keyOrId => {
  const table = PAY_TABLE_LIBRARY.find(x => x.id === keyOrId || x.slug === keyOrId ||
    analysisKey(x.familyId, standardVariant.valueVector(x, 5, {}), 5) === keyOrId);
  // A hand-entered table has no static asset: its first analysis is computed on this device and then cached.
  const custom = table ? undefined : await db.records("paytables").get(keyOrId);
  if (custom && custom.deletedAt == null) {
    const vector = standardVariant.valueVector(custom, 5, {});
    const customKey = analysisKey(custom.familyId, vector, 5);
    const cachedCustom = loaded.get(customKey) ?? await (async () => {
      const raw = await db.records("analyses").get(customKey);
      if (raw?.engineVersion !== ENGINE_VERSION) return undefined;
      try { return deserializeAnalysis(JSON.parse(await raw.perHandBlob.text())); } catch { return undefined; }
    })();
    if (cachedCustom) { retain(customKey, cachedCustom); return summary(cachedCustom); }
    return { compute: () => api.analyzeGame(custom.familyId, vector, 5) };
  }
  const key = table ? analysisKey(table.familyId, standardVariant.valueVector(table, 5, {}), 5) : keyOrId;
  const existing = loaded.get(key);
  if (existing) return summary(existing);
  const raw = await db.records("analyses").get(key);
  if (raw?.engineVersion === ENGINE_VERSION) {
    try {
      const analysis = deserializeAnalysis(JSON.parse(await raw.perHandBlob.text()));
      if (analysisKey(analysis.familyId, analysis.valueVector, analysis.betCoins) !== key) throw new Error("Cached analysis key mismatch");
      retain(key, analysis); return summary(analysis);
    } catch {
      // A corrupt derived cache can be replaced from verified static assets, never an EV fallback.
      await db.records("analyses").delete(key);
    }
  }
  if (!table) throw new Error("No cached analysis with this key. Analyze this pay table first.");
  try {
    const manifest = await loadPrecomputedManifest(download);
    return await cache(await loadPrecomputedAnalysis(table.id, manifest, download), table.id);
  } catch (downloadError) {
    // The static file is only a shortcut: the engine can compute the same analysis exactly on this device.
    return { compute: async () => {
      try { return await api.analyzeGame(table.familyId, standardVariant.valueVector(table, 5, {}), 5); }
      catch { throw downloadError; }
    } };
  }
});
const loadCharts = sharing(async keyOrId => {
  const charts = await findCharts(keyOrId);
  return "compute" in charts ? charts.compute() : charts;
});

const api: EngineAPI = {
  rollupDecisions: timeZone => rollupDecisions(timeZone, async (table, coins) => {
    const game = await statsEngine.game(table, coins);
    prepareSolver(game.analysis.familyId); // a confusion pair's tied deals are re-solved
    return game;
  }),
  async statistics(input) { return statsEngine.report(input); },
  async validateTraining(paytableId, coins, label) { return statsEngine.validateTraining(paytableId, coins, label); },
  async trainableLabels(paytableId, coins) { return statsEngine.trainableLabels(paytableId, coins); },
  async labelCatalog(paytableId, coins) { return statsEngine.labelCatalog(paytableId, coins); },
  async pairStreaks(paytableId, coins, pairs, limit) { return statsEngine.pairStreaks(paytableId, coins, pairs, limit); },
  async pairHits(paytableId, coins, canonicalHandId, pairs) { return statsEngine.pairHits(paytableId, coins, canonicalHandId, pairs); },
  async canonicalLabels(paytableId, coins, canonicalHandIds) { return statsEngine.canonicalLabels(paytableId, coins, canonicalHandIds); },
  async ladderChart(paytableId, tier) {
    const { value, analysis, list, index, values } = await ladderFor(paytableId, tier);
    return {
      familyId: list.familyId, tier, returnPct: list.returnPct, optimalReturnPct: value.returnPct, coins: analysis.betCoins,
      lines: list.lines.map((line, i) => ({ label: line.label, ...(line.alternatives ? { alternatives: [...line.alternatives] } : {}), freq: line.freq, dealable: index.dealable[i].length > 0, values: values[i] })),
      ...(list.sections ? { sections: list.sections.map(section => ({ title: section.title, startRank: section.startRank, endRank: section.endRank })) } : {}),
      tieBreakRule: list.tieBreakRule,
    };
  },
  async ladderExample(paytableId, tier, line) {
    const { key, analysis, list, index } = await ladderFor(paytableId, tier);
    registerTrainingAnalysis(key, analysis);
    return chartLineExample(list, index, line);
  },
  async switcherDiffer(paytableId, others, coins) { return statsEngine.switcherDiffer(paytableId, others, coins); },
  async heuristicCategories(paytableId, coins) { return statsEngine.heuristicCategories(paytableId, coins); },
  async scoreHeuristic(paytableId, coins, rule) { return statsEngine.scoreHeuristic(paytableId, coins, rule); },
  async suggestHeuristic(paytableId, coins, prefer, over) { return statsEngine.suggestHeuristic(paytableId, coins, prefer, over); },
  async prepareRound(paytableId, coins, lines, focus, target) {
    const random = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
    const dealt = dealRound(lines, random);
    if (focus || target) {
      const analysis = focus ? await statsEngine.prepareTarget(paytableId, coins, focus.label, focus.analysisKey)
        : target!.hand ? await api.analyzeHand(target!.hand as unknown as Hand, paytableId, coins)
        : target!.ladder ? await ladderDeal(paytableId, coins, target!.ladder)
        : target!.switcher ? await statsEngine.switcherDeal(paytableId, target!.switcher.others, coins, target!.switcher.differ)
        : await statsEngine.prepareDeal(paytableId, coins, target!);
      const remaining = Array.from({ length: 52 }, (_, i) => i).filter(card => !analysis.hand.includes(card));
      // Drills never draw or pay, but keep the same validated persistent round format.
      return { analysis, drawDecks: [remaining] };
    }
    return { analysis: await api.analyzeHand(dealt.hand, paytableId, coins), drawDecks: dealt.drawDecks };
  },
  async resolveRound(hand, mask, decks, paytableId, coins) {
    const table = await db.records("paytables").get(paytableId) ?? getLibraryPayTable(paytableId);
    return resolveRound(hand, mask, decks, table.familyId, standardVariant.valueVector(table, coins, {}));
  },
  async analyzeHand(cards, paytableId, coins) {
    const table = await db.records("paytables").get(paytableId) ?? getLibraryPayTable(paytableId);
    if ("deletedAt" in table && table.deletedAt != null) throw new Error("This pay table was deleted.");
    prepareSolver(table.familyId);
    return analyzeHandFast(cards, standardVariant.valueVector(table, coins, {}), table.familyId);
  },
  loadAnalysis: loadCharts,
  async readyCharts(paytableId) {
    const charts = await findCharts(paytableId);
    return "compute" in charts ? null : charts;
  },
  async analyzeGame(family, vector, betCoins, progress) {
    prepareSolver(family);
    const analysis = analyzeGame(family, vector, progress, { betCoins });
    const table = (await db.records("paytables").toArray()).find(x => x.familyId === family &&
      JSON.stringify(standardVariant.valueVector(x, betCoins, {})) === JSON.stringify(vector));
    if (!table) throw new Error("Save this pay table before computing its analysis.");
    const key = analysisKey(family, vector, betCoins);
    registerTrainingAnalysis(key, analysis);
    const strategyLists = STRATEGY_TIERS.map(tier => generateStrategyList(key, tier));
    return cache({ ...analysis, strategyLists }, table.id);
  },
  async previewGame(family, vector) {
    prepareSolver(family);
    const analysis = analyzeGame(family, vector, undefined, { betCoins: 5 });
    return { returnPct: analysis.returnPct, hitFreq: analysis.hitFreq, variance: analysis.variance, engineVersion: ENGINE_VERSION };
  },
  async tableSummary(paytableId, coins) {
    const { rankProbs: _probs, valueVector: _vector, ...figures } = await tableFigures(paytableId, coins, false);
    return figures;
  },
  async riskBand(input) {
    const figures = await tableFigures(input.paytableId, input.coins, true);
    return simulateRisk({
      outcomes: outcomesFrom(figures.rankProbs!, figures.valueVector, input.coins),
      hands: input.hands, betCents: input.betCents, mistakePct: input.mistakePct,
    });
  },
  async warmOffline(paytableId) {
    // Fetch (never parse) a built-in table's analysis file so the service worker keeps it for offline statistics and
    // drills. Skipped when it is already on this device; one try per table per run.
    const table = PAY_TABLE_LIBRARY.find(item => item.id === paytableId);
    if (!table || warmed.has(paytableId)) return false;
    warmed.add(paytableId);
    const key = analysisKey(table.familyId, standardVariant.valueVector(table, 5, {}), 5);
    if (loaded.has(key) || (await db.records("analyses").get(key))?.engineVersion === ENGINE_VERSION) return true;
    const entry = (await loadPrecomputedManifest(download)).entries.find(item => item.paytableId === paytableId);
    if (!entry) return false;
    const url = `/analyses/${entry.file}`;
    if (typeof caches !== "undefined" && await caches.match(url)) return true;
    const response = await fetchWithRetry(url);
    await response.arrayBuffer();
    return response.ok;
  },
  async hasStrategyCharts(paytableId) {
    const library = PAY_TABLE_LIBRARY.find(table => table.id === paytableId);
    if (library) return true;
    const row = await db.records("paytables").get(paytableId);
    if (!row || row.deletedAt != null) return false;
    const key = analysisKey(row.familyId, standardVariant.valueVector(row, 5, {}), 5);
    return loaded.has(key) || (await db.records("analyses").get(key))?.engineVersion === ENGINE_VERSION;
  },
  async strategyCitation(cards, paytableId, tier) {
    const value = await api.loadAnalysis(paytableId);
    const analysis = loaded.get(value.key);
    if (!analysis) throw new Error("The strategy charts were unloaded. Try again.");
    registerTrainingAnalysis(value.key, analysis);
    const list = value.strategyLists.find(item => item.tier === tier);
    if (!list) throw new Error(`No ${tier} chart for this table.`);
    prepareSolver(analysis.familyId);
    const hand = analyzeHandFast(cards, analysis.valueVector, analysis.familyId);
    const choice = strategyChoice(hand, list);
    const picked = hand.results.find(row => row.mask === choice.mask)!;
    return {
      tier, mask: choice.mask, label: picked.label, ev: picked.ev, bestMask: hand.best.mask, bestEv: hand.best.ev,
      line: choice.line, lineCount: list.lines.length, lineLabel: choice.line === null ? null : list.lines[choice.line].label,
      exception: choice.exception !== null, chartReturnPct: list.returnPct, optimalReturnPct: value.returnPct, familyId: analysis.familyId,
    };
  },
  async strategyDifference(paytableId, baseId, progress) {
    const row = await db.records("paytables").get(paytableId);
    if (!row || row.deletedAt != null) throw new Error("This pay table is no longer available.");
    const key = analysisKey(row.familyId, standardVariant.valueVector(row, 5, {}), 5);
    // This table's analysis: from memory or the device cache, else computed here with progress (then cached).
    if (!loaded.has(key) && (await db.records("analyses").get(key))?.engineVersion !== ENGINE_VERSION) {
      await api.analyzeGame(row.familyId, standardVariant.valueVector(row, 5, {}), 5, progress);
    }
    const mine = loaded.get((await api.loadAnalysis(paytableId)).key);
    const base = loaded.get((await api.loadAnalysis(baseId)).key);
    if (!mine || !base) throw new Error("The analyses were unloaded. Try again.");
    prepareSolver(mine.familyId); // tied deals are re-solved exactly
    const hands = new Map(getCanonicalHands().map(hand => [hand.id, hand.hand]));
    return { baseId, ...compareStrategies(mine, base, hands) };
  },
  async analyzeAcross(cards, targets) {
    const results: AcrossAnalysis[] = [];
    for (const target of targets) {
      const row = await db.records("paytables").get(target.paytableId);
      const table = row ?? PAY_TABLE_LIBRARY.find(item => item.id === target.paytableId);
      if (!table || (row && row.deletedAt != null)) continue;
      // One hand on many families: the direct solver (about 10 ms) beats building each family's subset tables (~0.5 s).
      const hand = analyzeHand(cards, standardVariant.valueVector(table, target.coins, {}), table.familyId);
      const evByMask = Array.from({ length: 32 }, () => 0);
      for (const hold of hand.results) evByMask[hold.mask] = hold.ev;
      results.push({ paytableId: target.paytableId, coins: target.coins, familyId: table.familyId, bestMask: hand.best.mask, bestLabel: hand.best.label, bestEv: hand.best.ev, evByMask });
    }
    return results;
  },
  async generateDrill(options) {
    await api.loadAnalysis(options.analysisKey);
    const analysis = loaded.get(options.analysisKey);
    if (analysis) registerTrainingAnalysis(options.analysisKey, analysis);
    return generateHand(options);
  },
};
/** A Strategy Ladder hand: one the chart line picks, where its hold is a best play. Charts are for max bet. */
async function ladderDeal(paytableId: string, coins: number, target: { tier: LadderTier; line: number }) {
  if (coins !== 5) throw new Error("The Strategy Ladder deals at 5 coins: strategy charts are for max bet.");
  const { key, analysis, list, index } = await ladderFor(paytableId, target.tier);
  registerTrainingAnalysis(key, analysis);
  const random = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
  const drill = ladderHand(list, index, target.line, random);
  prepareSolver(analysis.familyId);
  return analyzeHandFast(drill.hand, analysis.valueVector, analysis.familyId);
}
const statsEngine = new StatsEngine(async paytableId => {
  const value = await api.loadAnalysis(paytableId);
  const analysis = loaded.get(value.key);
  if (!analysis) throw new Error("Full analysis was evicted before statistics could read it.");
  return analysis;
}, prepareSolver);
expose(api);
