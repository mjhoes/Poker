import type { AnalysisProgress, DrillOptions, GameFamilyId, Hand, ValueVector } from "@perfect-draw/engine";
import type { GameAnalysis } from "@perfect-draw/engine";
import type { HandAnalysis, DrillHand } from "@perfect-draw/engine";
import type { StrategyList, StrategyTier } from "@perfect-draw/engine";
import type { ChartHoldValue, ChartLineExample, RoundOutcome } from "@perfect-draw/engine";
import type { HeuristicScore, HoldSelector, RuleAST } from "@perfect-draw/engine";
import type { StatsQuery, StatsReportView, Session } from "@perfect-draw/shared";
import type { RiskBand } from "./risk";

export type GamePreview = { returnPct: number; hitFreq: number; variance: number; engineVersion: string };
/** Whole-game figures for one table and bet, and where they came from. */
export type TableSummary = GamePreview & { familyId: GameFamilyId; betCoins: number; source: "library" | "saved" | "computed" };
export type AnalysisSummary = Omit<GameAnalysis, "perHand"> & { key: string; strategyLists: readonly StrategyList[] };
/** Which line of a strategy chart picks the hold for a hand (max bet), and how that compares with the best hold. */
export type StrategyCitation = {
  tier: StrategyTier; mask: number; label: string; ev: number; bestMask: number; bestEv: number;
  /** Index into the chart's lines; null when no line applies (draw five). */
  line: number | null; lineCount: number; lineLabel: string | null; exception: boolean;
  chartReturnPct: number; optimalReturnPct: number; familyId: GameFamilyId;
};
/** The same five cards on another table: its best hold and the value of every hold there (by mask). */
export type AcrossAnalysis = { paytableId: string; coins: number; familyId: GameFamilyId; bestMask: number; bestLabel: string; bestEv: number; evByMask: number[] };
/** How a table's perfect strategy differs from a built-in table of the same game, over every possible deal. */
export type StrategyDifference = {
  baseId: string; differPct: number;
  /** The most common deals where the best hold changes (the hand as dealt, and each table's best hold). */
  examples: { hand: number[]; best: string; bestMask: number; baseBest: string; baseBestMask: number; dealsPct: number }[];
};
/**
 * What an adaptive-training deal asks for: a confused pair (`labels` are then ignored) or categories, and/or a
 * close-call gap (total coins at the bet).
 * `strict`: only the asked-for categories, never any other hand (a review card).
 */
export type DealTarget = {
  labels?: string[]; pairs?: { correct: string; confusedWith: string }[]; closeCallMaxGap?: number; strict?: boolean;
  /** Strategy Ladder (5 coins): a deal where this chart line picks the hold and that hold is a best play. */
  ladder?: { tier: LadderTier; line: number };
  /** Pay Table Switcher, a round's first table: a deal whose best hold differs on one of `others` (`differ`), else any. */
  switcher?: { others: string[]; differ: boolean };
  /** Pay Table Switcher, a later table: these same cards. */
  hand?: number[];
  /** The pay table to deal on when it isn't the machine's (a Pay Table Switcher round's later table). */
  paytableId?: string;
};
export type LadderTier = "Beginner" | "Intermediate" | "Expert";
/** A strategy chart for the ladder: each line, and whether any deal can practice it (its hold is a best play there). */
export type LadderChart = {
  familyId: GameFamilyId; tier: LadderTier; returnPct: number; optimalReturnPct: number;
  /** The bet its values are for: 5, max bet. */
  coins: number;
  /** `values`: what the line's holds are worth, one for each in the order printed (null: no deal practices that one). */
  lines: { label: string; alternatives?: string[]; freq: number; dealable: boolean; values: (ChartHoldValue | null)[] }[];
  /** Deuces Wild charts come in sections by deuces held (line ranks `startRank` to before `endRank`). */
  sections?: { title: string; startRank: number; endRank: number }[];
  /** How to choose between two holds that both match the same line. */
  tieBreakRule: string;
};
export interface EngineAPI {
  rollupDecisions(timeZone: string): Promise<number>;
  /** A dealt round; a focused drill (`focus`) or an adaptive-training `target` picks the hand. */
  prepareRound(paytableId: string, coins: number, lines: number, focus?: Session["trainingFocus"], target?: DealTarget): Promise<{ analysis: HandAnalysis; drawDecks: number[][] }>;
  statistics(input: StatsQuery): Promise<StatsReportView>;
  validateTraining(paytableId: string, coins: number, label: string): Promise<string>;
  /** The categories that are a best hold on this table at this bet (sorted). */
  trainableLabels(paytableId: string, coins: number): Promise<string[]>;
  /** Today's review: each category that is a best hold on this table at this bet, its share of deals and its mean cost of a mistake (per coin). */
  labelCatalog(paytableId: string, coins: number): Promise<{ label: string; frequency: number; meanGap: number }[]>;
  /** The Weakness Trainer: each confusion pair's current run of right answers on its hands, up to `limit` (null: this table never deals it). */
  pairStreaks(paytableId: string, coins: number, pairs: { correct: string; confusedWith: string }[], limit: number): Promise<(number | null)[]>;
  /** The Weakness Trainer: which of these confusion pairs a hand (by canonical id) belongs to. */
  pairHits(paytableId: string, coins: number, canonicalHandId: number, pairs: { correct: string; confusedWith: string }[]): Promise<boolean[]>;
  /** The best holds (each once) that Statistics files these hands (by canonical id) under on this table at this bet. */
  canonicalLabels(paytableId: string, coins: number, canonicalHandIds: readonly number[]): Promise<string[]>;
  /** A table's Beginner, Intermediate or Expert chart, line by line, for the Strategy Ladder. */
  ladderChart(paytableId: string, tier: LadderTier): Promise<LadderChart>;
  /** The Strategy Ladder's lesson for a chart line: an example deal, the chart's hold and the closest lower line it beats. */
  ladderExample(paytableId: string, tier: LadderTier, line: number): Promise<ChartLineExample | null>;
  /** Heuristics: the hold categories a rule can name on this table at this bet. */
  heuristicCategories(paytableId: string, coins: number): Promise<string[]>;
  /** Heuristics: a card's exact score over every deal (an exception means "hold the other one"). */
  scoreHeuristic(paytableId: string, coins: number, rule: RuleAST): Promise<HeuristicScore>;
  /** Heuristics: "hold A over B" with up to two exceptions found by the engine, scored, and the bare rule's score. */
  suggestHeuristic(paytableId: string, coins: number, prefer: HoldSelector, over: HoldSelector): Promise<{ rule: RuleAST; score: HeuristicScore; bare: HeuristicScore }>;
  /** For the Pay Table Switcher: the share of deals (%) whose best hold differs between `paytableId` and each other table. */
  switcherDiffer(paytableId: string, others: string[], coins: number): Promise<{ paytableId: string; differPct: number }[]>;
  resolveRound(hand: Hand, mask: number, decks: number[][], paytableId: string, coins: number): Promise<RoundOutcome>;
  analyzeHand(cards: Hand, paytableId: string, coins: number): Promise<HandAnalysis>;
  analyzeGame(familyId: GameFamilyId, vector: ValueVector, betCoins: number, progress?: (value: AnalysisProgress) => void): Promise<AnalysisSummary>;
  loadAnalysis(keyOrPaytableId: string): Promise<AnalysisSummary>;
  /** The same, or null where the charts would have to be computed (about 20 s): it never starts that. */
  readyCharts(paytableId: string): Promise<AnalysisSummary | null>;
  /** Max-bet return for an unsaved pay table (the editor's live figure). Nothing is cached. */
  previewGame(familyId: GameFamilyId, vector: ValueVector): Promise<GamePreview>;
  /** Return, variance and hit frequency for a table at a bet, without loading the full hand-by-hand analysis. */
  tableSummary(paytableId: string, coins: number): Promise<TableSummary>;
  /**
   * The luck band for a stretch of play: 10th/50th/90th percentile result and the chance to finish ahead, from the
   * table's real hand distribution (computed once for a custom table or a bet below max, then saved).
   */
  riskBand(input: { paytableId: string; coins: number; betCents: number; hands: number; mistakePct: number }): Promise<RiskBand>;
  /** Downloads a built-in table's analysis file (without loading it) so it is available offline. */
  warmOffline(paytableId: string): Promise<boolean>;
  generateDrill(options: Omit<DrillOptions, "random">): Promise<DrillHand>;
  /** Whether a table's strategy charts are available without a long computation (built in, or computed before). */
  hasStrategyCharts(paytableId: string): Promise<boolean>;
  /** Cites the chart line that picks this hand's hold at max bet. May download or compute the table's analysis. */
  strategyCitation(cards: Hand, paytableId: string, tier: StrategyTier): Promise<StrategyCitation>;
  /** Compares perfect strategy with a built-in table (computes this table's full analysis first if needed, ~20 s). */
  strategyDifference(paytableId: string, baseId: string, progress?: (value: AnalysisProgress) => void): Promise<StrategyDifference>;
  /** The same hand on several tables (each at its own bet); deleted or unknown tables are skipped. */
  analyzeAcross(cards: Hand, targets: readonly { paytableId: string; coins: number }[]): Promise<AcrossAnalysis[]>;
}
