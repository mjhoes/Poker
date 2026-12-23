import { z } from "zod";
import { v7 } from "uuid";
import { drawDecksSchema, feedbackModeSchema, gradeSchema, handAnalysisSchema, outcomeSchema } from "./play-state";

export const newId = () => v7();
/**
 * A new id that sorts after `previous` even when the device clock has moved back since. Its time part then runs just
 * ahead of the clock; a record's own timestamps still say what the clock said.
 */
export const newIdAfter = (previous: string | undefined) => {
  const id = v7();
  return previous === undefined || id > previous ? id : v7({ msecs: parseInt(previous.slice(0, 8) + previous.slice(9, 13), 16) + 1 });
};
export const uuid = z.string().uuid().refine(id => id[14] === "7", "Expected a UUIDv7");
export const timestamp = z.number().int().nonnegative().safe();
export const cents = z.number().int().safe();
export const positiveCents = cents.positive();
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const familyIdSchema = z.enum(["jacks_or_better", "bonus_poker", "bonus_poker_deluxe", "double_bonus", "double_double_bonus", "deuces_wild"]);
export const variantKindSchema = z.enum(["standard", "ultimate_x", "super_times_pay", "multi_strike", "dream_card"]);
export const variantSchema = z.object({ kind: variantKindSchema.default("standard"), config: z.record(z.unknown()).default({}) }).default({ kind: "standard", config: {} });
export const variantStateSchema = z.record(z.unknown()).default({});
export const metadata = { updatedAt: timestamp, deletedAt: timestamp.nullable().default(null) };
export const entity = { id: uuid, ...metadata };
export const nameSchema = z.string().trim().min(1).max(100);
export const recentHandSchema = z.object({
  hand: z.array(z.number().int().min(0).max(51)).length(5).refine(cards => new Set(cards).size === 5, "Duplicate cards"),
  paytableId: hash, coins: z.number().int().min(1).max(5), at: timestamp,
});
/** The strategy charts a player can learn. */
export const ladderTierSchema = z.enum(["Beginner", "Intermediate", "Expert"]);
export const profileSchema = z.object({
  id: z.literal("local"), displayName: nameSchema.default("Player"), createdAt: timestamp, ...metadata,
  prefs: z.object({ activeSessionId: uuid.nullable().default(null), lastBackupAt: timestamp.nullable().default(null), lastBackupDecisionCount: z.number().int().nonnegative().default(0),
    /** Card colors: classic red/black, or four colors (diamonds blue, clubs green). */
    deckColors: z.enum(["two", "four"]).default("two"),
    /** Deal and draw animation pace, chosen at the table; applies to every machine. */
    dealSpeed: z.enum(["relaxed", "normal", "fast"]).default("normal"),
    /** The hold feedback shows the full chances table instead of the biggest differences; stays as the player left it. */
    fullBreakdown: z.boolean().default(false),
    /** The player's strategy chart, used by the ladder, the analyzer, the printed strategy and AI explanations. */
    strategyChart: ladderTierSchema.default("Beginner"),
    /** The Hand Analyzer's recent hands, newest first. */
    recentHands: z.array(recentHandSchema).max(20).default([]),
    /** No longer used: reviews had a daily cap before they had a set number of hands (`reviewLength`). Kept so older data parses. */
    dailyReviewCap: z.number().int().min(5).max(500).default(50),
    /** Hands in a Today's review session (docs/21-REVIEW-AND-WEAKNESS.md). */
    reviewLength: z.number().int().min(10).max(200).default(50) }).default({}),
});
export const providerSchema = z.enum(["openai", "anthropic"]);
export const aiSettingsSchema = z.object({
  id: z.literal("local"), ...metadata,
  visionProvider: providerSchema.default("anthropic"), visionModel: z.string().default(""),
  coachProvider: providerSchema.default("anthropic"), coachModel: z.string().default(""),
  heuristicsProvider: providerSchema.default("anthropic"), heuristicsModel: z.string().default(""),
  fallbackEnabled: z.boolean().default(false), rememberKeys: z.boolean().default(false),
  /** Light / medium / heavy model for coaching text; a non-empty *Model field overrides it. */
  coachTier: z.enum(["light", "medium", "heavy"]).default("heavy"),
  visionTier: z.enum(["light", "medium", "heavy"]).default("medium"),
  /** How AI writes heuristic cards' mnemonics. */
  mnemonicStyle: z.enum(["phrase", "acronym", "rhyme", "story"]).default("phrase"),
});
export const aiTierSchema = z.enum(["light", "medium", "heavy"]);
/** A saved AI explanation of one hold comparison, so the same question is never paid for twice. Not in backups. */
export const aiExplanationSchema = z.object({
  id: z.string().min(1).max(300), ...metadata, createdAt: timestamp,
  provider: providerSchema, model: z.string().min(1), tier: aiTierSchema, promptVersion: z.number().int().positive(),
  /** The strategy chart whose line it was given; null = none. Absent only in rows saved before this was recorded, whose older prompt version is no longer looked up. */
  chart: ladderTierSchema.nullable().optional(),
  explanation: z.object({
    summary: z.string().min(1).max(2000), why: z.string().min(1).max(2000), howToRemember: z.string().min(1).max(2000),
    commonMistake: z.string().max(2000).nullable(),
  }),
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), estCost: z.number().finite().nonnegative(),
});
/**
 * An AI coach report (F5.5, docs/19-CONTEXT-ANALYSIS-PLAN.md), written only from computed statistics: the scope it
 * covers, the facts it was given and the reply. Kept on this device and in backups.
 */
export const coachReportSchema = z.object({
  ...entity, createdAt: timestamp,
  scope: z.object({
    paytableId: hash, coins: z.number().int().min(1).max(5), mode: z.enum(["all", "free_play", "drill"]),
    since: timestamp.nullable(), until: timestamp.nullable(), denominationCents: z.number().int().positive().nullable(),
    /** The scope in words, as the Statistics page showed it. */
    summary: z.string().max(300),
  }),
  facts: z.record(z.string(), z.unknown()),
  report: z.object({
    headline: z.string().min(1).max(300), wins: z.array(z.string().min(1).max(400)).max(4),
    focus: z.array(z.string().min(1).max(400)).min(1).max(4), plan: z.array(z.string().min(1).max(400)).min(1).max(4),
  }),
  provider: providerSchema, model: z.string().min(1), promptVersion: z.number().int().positive(),
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), estCost: z.number().finite().nonnegative(),
});
export const aiKeySchema = z.object({ provider: providerSchema, key: z.string().min(1), ...metadata });
export const aiUsageSchema = z.object({
  ...entity, provider: providerSchema, model: z.string(), task: z.string(),
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(),
  estCost: z.number().finite().nonnegative(), createdAt: timestamp,
});
/** Engine-computed whole-game figures for one bet (coins per line). Small and regenerable. */
export const gameSummarySchema = z.object({
  returnPct: z.number().finite(), hitFreq: z.number().finite().min(0).max(1),
  variance: z.number().finite().nonnegative(), engineVersion: z.string(),
  /** Chance of each final hand under optimal play (the luck band's distribution); absent on figures saved earlier. */
  rankProbs: z.array(z.number().finite().min(0).max(1)).max(32).optional(),
});
export const paytableSchema = z.object({
  id: hash, ...metadata, familyId: familyIdSchema, name: nameSchema,
  pays: z.record(z.tuple([z.number().finite().nonnegative(), z.number().finite().nonnegative(), z.number().finite().nonnegative(), z.number().finite().nonnegative(), z.number().finite().nonnegative()])),
  source: z.enum(["library", "photo", "manual"]), createdAt: timestamp,
  /** Engine-computed max-bet (5-coin) figures for a custom table, saved with it so lists can show the return. */
  computed: gameSummarySchema.optional(),
  /** Saved per-bet figures (keys "1"–"5"), so the table analysis panel never recomputes or downloads twice. */
  summaries: z.record(z.enum(["1", "2", "3", "4", "5"]), gameSummarySchema).optional(),
});
export const analysisSchema = z.object({
  key: hash, ...metadata, paytableId: hash, variantKind: variantKindSchema.default("standard"),
  variantStateKey: z.string().default("standard"), returnPct: z.number().finite(),
  variance: z.number().finite().nonnegative(), hitFreq: z.number().finite().min(0).max(1),
  rankProbs: z.array(z.number().finite().min(0).max(1)), perHandBlob: z.instanceof(Blob),
  strategyLists: z.array(z.unknown()), engineVersion: z.string(), computedAt: timestamp,
});
export const machineDraftSchema = z.object({
  name: nameSchema, paytableId: hash, variant: variantSchema,
  denominationCents: positiveCents.max(100000), coins: z.number().int().min(1).max(5).default(5),
  lines: z.union([z.literal(1), z.literal(3), z.literal(5), z.literal(10)]).default(1),
  theme: z.enum(["felt", "midnight", "classic", "royal", "ocean", "onyx"]).default("felt"),
  speed: z.enum(["relaxed", "normal", "fast"]).default("normal"),
  /** Light the pay table's row when the dealt hand already pays (no cards are held for you), as most machines do. */
  highlightDealtWin: z.boolean().default(true),
  defaultWalletId: uuid, casinoName: z.string().max(120).default(""),
  location: z.string().max(200).default(""), notes: z.string().max(2000).default(""),
});
export const machineSchema = machineDraftSchema.extend({ ...entity });
export const walletSchema = z.object({ ...entity, name: nameSchema, balanceCents: cents.nonnegative(), createdAt: timestamp });
export const ledgerSchema = z.object({
  ...entity, walletId: uuid, sessionId: uuid.optional(), transferId: uuid.optional(),
  type: z.enum(["topup", "transfer", "bet", "win", "adjust"]), amountCents: cents,
  balanceAfterCents: cents.nonnegative(), createdAt: timestamp,
});
export const handSchema = z.array(z.number().int().min(0).max(51)).refine(cards => cards.length === 0 || cards.length === 5, "A hand must have five cards").refine(cards => new Set(cards).size === cards.length, "Cards must be distinct");
export const sessionStateSchema = z.object({
  hand: handSchema.default([]), heldMask: z.number().int().min(0).max(31).default(0),
  phase: z.enum(["ready", "holding", "complete"]).default("ready"),
  credits: z.number().finite().nonnegative().default(0), variantState: variantStateSchema,
  creditRemainderCents: cents.nonnegative().default(0),
  primaryGrade: gradeSchema.nullable().default(null),
  handId: uuid.nullable().default(null), handIndex: z.number().int().nonnegative().default(0),
  dealtAt: timestamp.nullable().default(null), decisionStartedAt: timestamp.nullable().default(null),
  decisionElapsedMs: timestamp.default(0), analysis: handAnalysisSchema.nullable().default(null),
  drawDecks: drawDecksSchema.default([]), feedbackMode: feedbackModeSchema.default("warn_before_draw"),
  warning: gradeSchema.nullable().default(null), feedback: gradeSchema.nullable().default(null),
  outcome: outcomeSchema.nullable().default(null), attempts: z.number().int().nonnegative().default(0),
  priorOutcome: z.string().nullable().default(null),
  /** Coins per line chosen for the next deal; null means the machine's default bet. */
  betCoins: z.number().int().min(1).max(5).nullable().default(null),
  /** Coins per line locked for the hand in play (or last played); null on hands dealt before bets could change. */
  handCoins: z.number().int().min(1).max(5).nullable().default(null),
  /** The pay table of the hand in play when it isn't the machine's (a Pay Table Switcher round); null = the machine's. */
  handPaytableId: hash.nullable().default(null),
}).superRefine((state, ctx) => {
  if (state.hand.length === 0 && (state.heldMask !== 0 || state.phase !== "ready")) ctx.addIssue({ code: "custom", message: "A non-ready state needs a hand" });
  if (state.handId) {
    if (!state.analysis || state.dealtAt === null || state.handIndex < 1 || !state.drawDecks.length) {
      ctx.addIssue({ code: "custom", message: "A dealt round requires its analysis, draw decks, timestamp and index" });
    } else {
      if (state.drawDecks.some(deck => deck.some(card => state.analysis!.hand.includes(card)))) ctx.addIssue({ code: "custom", message: "Draw decks must exclude all originally dealt cards" });
      if (state.phase === "holding" && state.hand.some((card, index) => card !== state.analysis!.hand[index])) ctx.addIssue({ code: "custom", message: "Holding cards must match the original deal" });
    }
    if (state.phase === "complete" && !state.feedback) ctx.addIssue({ code: "custom", message: "A completed round requires saved feedback" });
  }
});
export const sessionSummarySchema = z.object({
  hands: z.number().int().nonnegative().default(0), coinInCents: cents.nonnegative().default(0),
  netCents: cents.default(0), errors: z.number().int().nonnegative().default(0),
  evLost: z.number().finite().nonnegative().default(0), biggestWinCents: cents.nonnegative().default(0),
  topMistakes: z.array(z.object({ label: z.string(), count: z.number().int().nonnegative() })).default([]),
  mistakeCounts: z.record(z.number().int().nonnegative()).default({}),
}).default({});
/**
 * Strategy Ladder progress (docs/16-ADAPTIVE-TRAINING-ROUND-B.md): the chart, its practicable lines (chart line indexes,
 * top-down), how many are unlocked (`step`; past the last = mixed review), the run of right answers on the newest
 * line, and the line of the hand in play.
 */
export const ladderStateSchema = z.object({
  tier: ladderTierSchema,
  lines: z.array(z.number().int().min(0).max(500)).min(1).max(200),
  step: z.number().int().min(1), streak: z.number().int().min(0),
  pending: z.number().int().min(0).nullable().default(null),
  /** The line the last answered hand practiced, and whether it was the newest then; null once the next hand is dealt. */
  answered: z.object({ line: z.number().int().min(0), isNew: z.boolean() }).nullable().default(null),
  /** The highest step whose lesson was read, or whose line was already being practiced. Ladders from before lessons: 0. */
  taught: z.number().int().min(0).default(0),
  /** Hands still to come that are sure to practice the newest line, after its lesson; then earlier lines mix in. */
  fresh: z.number().int().min(0).default(0),
  /**
   * When this ladder's progress last changed (started, started over, or answered). The latest ladder on a chart is the
   * one with the newest progress, not the newest session update: closing an old session must not undo a Start over.
   */
  progressAt: timestamp,
});
/** Pay Table Switcher: the tables (the machine's first) and the round in play (its cards, and the next table's index). */
export const switcherStateSchema = z.object({
  tables: z.array(hash).min(2).max(3),
  round: z.object({ hand: z.array(z.number().int().min(0).max(51)).length(5), next: z.number().int().min(1).max(3) }).nullable().default(null),
});
const labelSchema = z.string().min(1).max(250);
/**
 * A Today's review session (docs/21-REVIEW-AND-WEAKNESS.md): its length, the hand in play and why it was dealt, misses
 * waiting to come back, the categories already dealt, and its tallies. Sessions from before this have none and start
 * one on their next hand.
 */
export const reviewStateSchema = z.object({
  length: z.number().int().min(1).max(5000), answered: z.number().int().min(0),
  pending: z.object({ label: labelSchema.nullable(), reason: z.enum(["due", "retry", "ahead", "rare", "ordinary"]), tries: z.number().int().min(0).max(10) }).nullable().default(null),
  missed: z.array(z.object({ label: labelSchema, at: z.number().int().min(0), tries: z.number().int().min(1).max(10) })).max(200).default([]),
  dealt: z.array(labelSchema).max(500).default([]),
  dueReviewed: z.number().int().min(0).default(0), mistakes: z.number().int().min(0).default(0),
});
/**
 * The extra cards held in a pair's mistakes (the engine's `extraCards`): each different [best hold, hold chosen] count
 * once. For naming only; labels stay the key. Absent = not known for every mistake (saved before this was recorded).
 */
export const heldExtrasSchema = z.array(z.tuple([z.number().int().min(0).max(3), z.number().int().min(0).max(3)])).max(16).optional();
export type HeldExtras = z.infer<typeof heldExtrasSchema>;
const targetSchema = z.object({ bestLabel: labelSchema, chosenLabel: labelSchema, extras: heldExtrasSchema, weight: z.number().finite().nonnegative(), streak: z.number().int().min(0).default(0) });
/** Adaptive training plan for a Rapid Drill session (docs/15-ADAPTIVE-TRAINING-PLAN.md). */
export const trainingSchema = z.object({
  kind: z.enum(["review", "weakness", "close_calls", "ladder", "switcher"]),
  /** No longer used (the review's daily cap). Kept so older sessions parse. */
  keepGoing: z.boolean().default(false),
  review: reviewStateSchema.optional(),
  /** Close calls: the largest EV gap between the best two holds, in credits per coin bet. */
  closeCallPerCoin: z.number().min(0.01).max(0.5).optional(),
  /** Weakness Trainer: the confusion pairs to train, weighted by what they cost, each with its run of right answers. */
  targets: z.array(targetSchema).max(5).optional(),
  /** Weakness Trainer: the hands played when the targets were last read (they're re-read every 25 hands). */
  targetsAt: z.number().int().min(0).optional(),
  /** Weakness Trainer: the target the hand in play was dealt for. */
  pendingTarget: z.number().int().min(0).max(4).nullable().optional(),
  /** Weakness Trainer: every target whose hands include the hand in play (its first answer updates each one's run). */
  pendingPairs: z.array(z.number().int().min(0).max(4)).max(5).optional(),
  /** Weakness Trainer: pairs fixed in this session (answered right PAIR_FIXED_STREAK times in a row). */
  fixed: z.array(targetSchema).max(50).optional(),
  ladder: ladderStateSchema.optional(),
  switcher: switcherStateSchema.optional(),
}).refine(training => (training.kind === "ladder") === !!training.ladder && (training.kind === "switcher") === !!training.switcher,
  "A Strategy Ladder or Pay Table Switcher session needs its plan.");
export const paceSchema = z.object({
  targetHandsPerHour: z.number().int().min(100).max(3000), accuracyPct: z.number().min(90).max(100),
  /** The trip whose needed pace set the target, if any. */
  tripId: uuid.optional(),
});
export const sessionSchema = z.object({
  ...entity, machineId: uuid, walletId: uuid,
  // Snapshot terms: editing a machine must not change a hand already in progress.
  machineSnapshot: machineDraftSchema,
  variant: variantSchema,
  mode: z.enum(["free_play", "drill", "weakness", "close_calls", "ladder", "switcher", "exam", "casino_log"]).default("free_play"),
  status: z.enum(["active", "paused", "closed"]).default("active"), state: sessionStateSchema,
  startedAt: timestamp, endedAt: timestamp.nullable().default(null), summary: sessionSummarySchema,
  activeMs: z.number().finite().nonnegative().default(0), handsPerHour: z.number().finite().nonnegative().default(0),
  trainingFocus: z.object({ label: z.string().min(1).max(250), analysisKey: hash }).nullable().default(null),
  virtualCoinInCents: cents.nonnegative().default(0), virtualPoints: z.number().finite().nonnegative().default(0),
  /** Casino-Pace Mode: a Free Play session trained toward a pace while holding an accuracy bar (% of perfect play's EV). */
  pace: paceSchema.nullable().default(null),
  training: trainingSchema.nullable().default(null),
});
export const decisionSchema = z.object({
  ...entity, sessionId: uuid, paytableId: hash, analysisKey: hash,
  variantKind: variantKindSchema.default("standard"), variantState: variantStateSchema,
  canonicalHandId: z.number().int().nonnegative(), dealtCards: handSchema.refine(x => x.length === 5),
  chosenMask: z.number().int().min(0).max(31), bestMask: z.number().int().min(0).max(31),
  chosenEv: z.number().finite(), bestEv: z.number().finite(), evLoss: z.number().finite().nonnegative(),
  chosenLabel: z.string(), bestLabel: z.string(), gapToSecond: z.number().finite().nonnegative(),
  decisionMs: z.number().finite().nonnegative(), handIndexInSession: z.number().int().nonnegative(),
  msSinceSessionStart: z.number().finite().nonnegative(), priorOutcome: z.string().nullable(), createdAt: timestamp,
  handId: uuid.nullable().default(null), isCorrection: z.boolean().default(false), attemptIndex: z.number().int().nonnegative().default(0),
  coins: z.number().int().min(1).max(5).default(5), lines: z.number().int().min(1).max(10).default(1),
  denominationCents: positiveCents.default(25),
});
export type Paytable = z.infer<typeof paytableSchema>;
export type GameSummary = z.infer<typeof gameSummarySchema>;
export type RecentHand = z.infer<typeof recentHandSchema>;
export type AiTier = z.infer<typeof aiTierSchema>;
export type AiSettings = z.infer<typeof aiSettingsSchema>;
export type AiExplanation = z.infer<typeof aiExplanationSchema>;
export type AiProvider = z.infer<typeof providerSchema>;
export type Machine = z.infer<typeof machineSchema>;
export type MachineDraft = z.infer<typeof machineDraftSchema>;
export type Wallet = z.infer<typeof walletSchema>;
export type WalletLedger = z.infer<typeof ledgerSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type SessionState = z.infer<typeof sessionStateSchema>;
