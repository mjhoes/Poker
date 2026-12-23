import { canonicalizeHand, gradeDecision, standardVariant } from "@perfect-draw/engine";
import { analysisKey } from "@perfect-draw/paytables";
import {
  decisionSchema, drawDecksSchema, handAnalysisSchema, newId, outcomeSchema, sessionSchema, uuid,
} from "@perfect-draw/shared";
import type { PlayService, Session } from "@perfect-draw/shared";
import type { EngineAPI } from "../worker/engine-api";
import { engineClient } from "../worker/client";
import { db, requireRecord, stamp } from "../data/db";
import { postLedger } from "./wallets";
import { decisionService } from "./decisions";
import { creditState } from "./money";
import { betForNextDeal } from "./bet";
import { recordAnswer, trainingService } from "./training";
import { ladderAnswer, switcherDealt } from "../training/plans";
import { addFixed, PAIR_FIXED_STREAK, reviewAnswer, reviewDealt, weaknessAnswer } from "../training/core";

type PlayEngine = Pick<EngineAPI, "prepareRound" | "resolveRound">;
type PlayPlan = Pick<typeof trainingService, "nextDeal"> & Partial<Pick<typeof trainingService, "pairHits" | "pairStreaks">>;
const pairsOf = (list: readonly { bestLabel: string; chosenLabel: string }[]) => JSON.stringify(list.map(target => [target.bestLabel, target.chosenLabel]));
const transactionTables = () => [db.records("sessions"), db.records("wallets"), db.records("walletLedger"), db.records("decisions"), db.records("categoryMastery")];
const active = (session: Session) => {
  if (session.status !== "active") throw new Error("Resume this session before playing.");
  if (!["free_play", "drill"].includes(session.mode)) throw new Error("Unsupported play mode.");
  if (session.variant.kind !== "standard" || session.machineSnapshot.variant.kind !== "standard") throw new Error("This game variant is not supported yet.");
};
const HOLD_CHANGED = "Your hold or feedback mode changed. Submit the current selection again.";
const safeCents = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("This payout or bet cannot be represented as whole safe cents.");
  return value;
};
/** Dependency injection is for deterministic tests; production always uses the real worker and training plans. */
export function createPlayService(getEngine: () => PlayEngine = engineClient, plan: PlayPlan = trainingService): PlayService {
  return {
    async deal(id: string, expectedHandId: string | null) {
      uuid.parse(id); if (expectedHandId !== null) uuid.parse(expectedHandId);
      const initial = await requireRecord("sessions", id); active(initial);
      if (initial.state.handId !== expectedHandId) throw new Error("This session has moved to another hand.");
      if (initial.state.handId && initial.state.phase === "holding") throw new Error("Finish the current hand before dealing.");
      const config = initial.machineSnapshot;
      // The bet chosen at the table (or the machine's default) is locked for this hand.
      const coins = betForNextDeal(initial);
      // An adaptive-training session asks its plan what the next hand should be (a due card, a weakness, a close call).
      const planned = initial.training ? await plan.nextDeal(initial, coins) : undefined;
      const target = planned?.target;
      const lines = initial.mode === "drill" ? 1 : config.lines;
      // A Pay Table Switcher round deals its later hands on another table of the same game.
      const dealOn = target?.paytableId ?? config.paytableId;
      const prepared = target
        ? await getEngine().prepareRound(dealOn, coins, lines, initial.trainingFocus, target)
        : await getEngine().prepareRound(dealOn, coins, lines, initial.trainingFocus);
      const analysis = handAnalysisSchema.parse(prepared.analysis);
      const drawDecks = drawDecksSchema.parse(prepared.drawDecks);
      if (drawDecks.length !== (initial.mode === "drill" ? 1 : config.lines) ||
        drawDecks.some(deck => deck.some(card => analysis.hand.includes(card)))) throw new Error("The engine returned inconsistent draw decks.");
      // The Weakness Trainer: every target this hand belongs to, however it was dealt (its first answer updates each run).
      const weakness = planned?.weakness;
      const pendingPairs = weakness ? await (plan.pairHits ?? trainingService.pairHits)(dealOn, coins, analysis.hand, weakness.targets) : undefined;
      return db.transaction("rw", transactionTables(), async () => {
        const session = await requireRecord("sessions", id); active(session);
        if (session.state.handId !== expectedHandId) return session; // A concurrent deal already committed.
        if (session.state.handId && session.state.phase === "holding") throw new Error("Finish the current hand.");
        if (betForNextDeal(session) !== coins) throw new Error("The bet changed while dealing. Deal again.");
        let balanceDisplay = creditState((await requireRecord("wallets", session.walletId)).balanceCents, config.denominationCents);
        const bet = session.mode === "drill" ? 0 : safeCents(standardVariant.betCoins(coins, config.lines) * config.denominationCents);
        if (bet) {
          const wallet = await requireRecord("wallets", session.walletId);
          if (wallet.balanceCents < bet) throw new Error("Insufficient credits in this wallet. Add credits to keep playing.");
          balanceDisplay = creditState((await postLedger(session.walletId, -bet, "bet", { sessionId: id })).balanceCents, config.denominationCents);
        }
        const now = Date.now();
        // The ladder remembers which chart line this hand practices; the Switcher moves its round along.
        let training = session.training;
        if (training?.ladder && target?.ladder) training = { ...training, ladder: { ...training.ladder, pending: target.ladder.line, answered: null } };
        if (training?.switcher && target) training = { ...training, switcher: switcherDealt(training.switcher, analysis.hand, !!target.hand) };
        // A review remembers why this hand was dealt; the Weakness Trainer, which target it practices (and new targets).
        if (training?.kind === "review" && planned?.review) training = { ...training, review: reviewDealt(training.review ?? planned.review.state, planned.review.pick) };
        if (training?.kind === "weakness" && weakness) {
          // The plan read this session's targets; if they changed meanwhile, its indices could name other pairs.
          if (pairsOf(training.targets ?? []) !== pairsOf(initial.training?.targets ?? [])) throw new Error("The training targets changed while dealing. Deal again.");
          training = {
            ...training, targets: weakness.targets, pendingTarget: weakness.target, pendingPairs,
            fixed: weakness.fixed.length ? addFixed(training.fixed, weakness.fixed) : training.fixed,
            ...(weakness.refreshedAt !== undefined ? { targetsAt: weakness.refreshedAt } : {}),
          };
        }
        const next = sessionSchema.parse({
          ...session, updatedAt: now, training,
          summary: { ...session.summary, coinInCents: session.summary.coinInCents + bet, netCents: session.summary.netCents - bet },
          state: {
            ...session.state, hand: analysis.hand, heldMask: 0, phase: "holding", ...balanceDisplay, primaryGrade: null,
            handId: newId(), handIndex: session.summary.hands + 1, dealtAt: now, decisionStartedAt: now,
            decisionElapsedMs: 0, analysis, drawDecks, warning: null, feedback: null, outcome: null, attempts: 0, handCoins: coins,
            handPaytableId: dealOn === config.paytableId ? null : dealOn,
          },
        });
        await db.records("sessions").put(next); return next;
      });
    },
    async submit(id: string, handId: string, confirmMistake = false, shownMask?: number) {
      uuid.parse(id); uuid.parse(handId);
      const initial = await requireRecord("sessions", id); active(initial);
      if (initial.state.handId !== handId) throw new Error("This hand is no longer current.");
      if (initial.state.phase === "complete") return initial; // Repeat clicks never pay or log twice.
      const analysis = initial.state.analysis;
      if (!analysis || initial.state.phase !== "holding") throw new Error("Deal a hand first.");
      const mask = initial.state.heldMask;
      if (shownMask !== undefined && shownMask !== mask) throw new Error(HOLD_CHANGED); // For example in another tab.
      const config = initial.machineSnapshot;
      const coins = initial.state.handCoins ?? config.coins;
      const paytableId = initial.state.handPaytableId ?? config.paytableId;
      const submittedAt = Date.now();
      const grade = gradeDecision(analysis, mask, initial.mode === "drill" ? 1 : config.lines);
      const warn = initial.mode === "free_play" && initial.state.feedbackMode === "warn_before_draw" && !grade.correct;
      if (confirmMistake && (!warn || initial.state.warning?.chosenMask !== mask)) throw new Error("Review this hold before confirming the warning.");
      const shouldWarn = warn && !confirmMistake;
      const outcome = initial.mode === "free_play" && !shouldWarn
        ? outcomeSchema.parse(await getEngine().resolveRound(analysis.hand, mask, initial.state.drawDecks, paytableId, coins)) : null;
      if (outcome && outcome.lines.length !== config.lines) throw new Error("Engine line count does not match this machine.");
      // The Weakness Trainer: the runs of the pairs this hand belongs to as history has them now, before this answer. The
      // session may have been paused since the deal, and answers in other sessions count too.
      const hits = initial.training?.kind === "weakness" && initial.state.attempts === 0
        ? initial.training.pendingPairs ?? (initial.training.pendingTarget != null ? [initial.training.pendingTarget] : []) : [];
      const hitTargets = hits.map(index => initial.training?.targets?.[index]).filter(target => !!target);
      const history = hitTargets.length ? await (plan.pairStreaks ?? trainingService.pairStreaks)(paytableId, coins,
        hitTargets.map(target => ({ correct: target.bestLabel, confusedWith: target.chosenLabel })), PAIR_FIXED_STREAK) : [];
      return db.transaction("rw", transactionTables(), async () => {
        const session = await requireRecord("sessions", id); active(session);
        if (session.state.handId !== handId) throw new Error("This hand is no longer current.");
        if (session.state.phase === "complete") return session;
        if (session.state.heldMask !== mask || session.state.feedbackMode !== initial.state.feedbackMode) throw new Error(HOLD_CHANGED);
        let training = session.training;
        // Repeated warning/confirmation clicks reuse the logged attempt.
        const reuseWarning = session.state.warning?.chosenMask === mask;
        let attempts = session.state.attempts;
        if (!reuseWarning) {
          const decision = decisionSchema.parse({
            id: attempts === 0 ? handId : newId(), ...stamp(), sessionId: id, handId,
            paytableId, analysisKey: analysisKey(analysis.familyId, analysis.valueVector, coins),
            variantKind: session.variant.kind, variantState: session.state.variantState,
            canonicalHandId: canonicalizeHand(analysis.hand).id, dealtCards: analysis.hand,
            ...grade, decisionMs: session.state.decisionElapsedMs + Math.max(0, submittedAt - (session.state.decisionStartedAt ?? submittedAt)),
            handIndexInSession: session.state.handIndex, msSinceSessionStart: Math.max(0, submittedAt - session.startedAt),
            priorOutcome: session.state.priorOutcome, createdAt: submittedAt, attemptIndex: attempts,
            isCorrection: attempts > 0, coins, lines: initial.mode === "drill" ? 1 : config.lines,
            denominationCents: config.denominationCents,
          });
          await decisionService.record(decision);
          // Every first decision updates the review card of the hand's best-hold category.
          if (attempts === 0) await recordAnswer({ familyId: analysis.familyId, label: grade.bestLabel, correct: grade.correct, evLossPerCoin: grade.evLoss / coins, at: submittedAt });
          // The Strategy Ladder climbs on first answers to its newest line.
          if (attempts === 0 && training?.ladder) training = { ...training, ladder: ladderAnswer(training.ladder, grade.correct, submittedAt) };
          // A review counts the hand and brings a miss back later. The Weakness Trainer extends or resets the run of every
          // target this hand belongs to, targeted or not (a hand dealt before pendingPairs existed: its target only).
          if (attempts === 0 && training?.review) training = { ...training, review: reviewAnswer(training.review, grade.bestLabel, grade.correct) };
          if (attempts === 0 && training?.kind === "weakness") {
            if (pairsOf(training.targets ?? []) !== pairsOf(initial.training?.targets ?? [])) throw new Error("The training targets changed. Submit again.");
            const known = new Map(hits.filter(index => training!.targets?.[index]).map((index, at) => [index, history[at]]));
            const current = (training.targets ?? []).map((target, index) => known.get(index) == null ? target : { ...target, streak: known.get(index)! });
            const { targets, fixed } = weaknessAnswer(current, hits, grade.correct);
            training = { ...training, targets, pendingTarget: null, pendingPairs: [], fixed: fixed.length ? addFixed(training.fixed, fixed) : training.fixed };
          }
          attempts++;
        }
        if (shouldWarn) {
          // Never earlier than the hold it warns about (see `toggleHold`).
          const next = sessionSchema.parse({ ...session, updatedAt: Math.max(Date.now(), session.updatedAt), state: { ...session.state, warning: grade, attempts, primaryGrade: session.state.primaryGrade ?? grade } });
          await db.records("sessions").put(next); return next;
        }
        const first = await db.records("decisions").get(handId);
        if (!first && !session.state.primaryGrade) throw new Error("Original decision record is missing.");
        const firstGrade = first ? gradeDecision(analysis, first.chosenMask, initial.mode === "drill" ? 1 : config.lines) : session.state.primaryGrade!;
        const payout = outcome ? safeCents(outcome.totalPayoutCoins * config.denominationCents) : 0;
        let balanceDisplay = creditState((await requireRecord("wallets", session.walletId)).balanceCents, config.denominationCents);
        if (payout) balanceDisplay = creditState((await postLedger(session.walletId, payout, "win", { sessionId: id })).balanceCents, config.denominationCents);
        const mistakeCounts = { ...session.summary.mistakeCounts };
        if (!firstGrade.correct) {
          const label = `${firstGrade.bestLabel} → ${firstGrade.chosenLabel}`;
          mistakeCounts[label] = (mistakeCounts[label] ?? 0) + 1;
        }
        const next = sessionSchema.parse({
          ...session, updatedAt: Date.now(), training,
          summary: {
            ...session.summary, hands: session.summary.hands + 1,
            netCents: session.summary.netCents + payout,
            errors: session.summary.errors + (firstGrade.correct ? 0 : 1),
            evLost: session.summary.evLost + firstGrade.totalEvLoss,
            biggestWinCents: Math.max(session.summary.biggestWinCents, payout),
            mistakeCounts,
            topMistakes: Object.entries(mistakeCounts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([label, count]) => ({ label, count })),
          },
          state: {
            ...session.state, phase: "complete", ...balanceDisplay, attempts, warning: null, feedback: grade, outcome,
            hand: outcome?.lines[0].hand ?? session.state.hand, decisionStartedAt: null,
            priorOutcome: outcome ? outcome.lines.map(line => line.rank).join(",") : grade.correct ? "correct" : "mistake",
          },
        });
        await db.records("sessions").put(next); return next;
      });
    },
  };
}
export const playService = createPlayService();
