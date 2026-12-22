import * as z from "zod/v4";
import { aiExplanationSchema } from "@perfect-draw/shared";
import type { AiExplanation, AiProvider, AiTier } from "@perfect-draw/shared";
import { db } from "../data/db";
import { checkNumbers, EXPLAIN_PROMPT_VERSION, EXPLAIN_SYSTEM, explainPrompt, explainRetryNote, factNumbers } from "./explain-facts";
import type { ExplainFacts } from "./explain-facts";
import type { LadderTier } from "../worker/engine-api";
import { estimateCallCost, modelFor, modelInfo } from "./models";
import { runTask } from "./router";
import { AiError } from "./types";

const explanationSchema = z.object({
  summary: z.string(), why: z.string(), howToRemember: z.string(), commonMistake: z.string().nullable(),
});
export type Explanation = z.infer<typeof explanationSchema>;

/** Typical reply size in tokens, including thinking or reasoning (billed as output), for the cost estimate. */
const TYPICAL_OUTPUT_TOKENS = 1200;

/** Prefix of the number-check failure, so it can be told apart from other malformed replies. */
const STRAY_NUMBERS = "Numbers not in the DATA: ";
/**
 * Saved under the model that actually wrote it (a fallback may answer for the one asked), so lookups never mix models,
 * and under the strategy chart whose line it was given ("none" when there was none). IDs from before charts were recorded
 * end at the key: nothing is saved under those any more, so a new explanation never replaces an older one.
 */
const savedId = (key: string, provider: AiProvider, model: string, chart: LadderTier | "none") => `${olderId(key, provider, model)}|${chart}`;
const olderId = (key: string, provider: AiProvider, model: string) => `v${EXPLAIN_PROMPT_VERSION}|${provider}|${model}|${key}`;
/** The chart whose line an explanation was given; null = none. Older rows had Expert's at max bet. */
const chartGiven = (row: AiExplanation, key: string) => row.chart === undefined ? (key.split("|")[2] === "5" ? "Expert" : null) : row.chart;
/**
 * The one to show a player on `chart`. An explanation may quote its chart's line, so never one given another chart's: the
 * chart's own first, else one given no chart's line; the newest of either.
 */
const suiting = (rows: readonly (AiExplanation | undefined)[], key: string, chart: LadderTier) => rows
  .flatMap(row => { const given = row && chartGiven(row, key); return row && (given === null || given === chart) ? [{ row, own: given === chart }] : []; })
  .sort((a, b) => Number(b.own) - Number(a.own) || b.row.createdAt - a.row.createdAt)[0]?.row ?? null;
const textOf = (explanation: Explanation) => [explanation.summary, explanation.why, explanation.howToRemember, explanation.commonMistake ?? ""].join(" ");

export const explainService = {
  /** About what one explanation will cost, before asking: the request's size plus a typical reply. */
  estimate(facts: ExplainFacts, provider: AiProvider, tier: AiTier) {
    return estimateCallCost(modelFor(provider, tier).id, EXPLAIN_SYSTEM + explainPrompt(facts), TYPICAL_OUTPUT_TOKENS);
  },
  /** The saved explanation from a model that suits the player's strategy chart: given its line, or no chart's. */
  async saved(key: string, provider: AiProvider, tier: AiTier, chart: LadderTier): Promise<AiExplanation | null> {
    const model = modelFor(provider, tier).id;
    const rows = await db.records("aiExplanations").bulkGet([savedId(key, provider, model, chart), olderId(key, provider, model), savedId(key, provider, model, "none")]);
    return suiting(rows, key, chart);
  },
  /** The one from any model that suits the player's chart best (viewing it is free, even without a key). */
  async latest(key: string, chart: LadderTier): Promise<AiExplanation | null> {
    const prefix = `v${EXPLAIN_PROMPT_VERSION}|`, suffixes = [`|${key}`, `|${key}|${chart}`, `|${key}|none`];
    const rows = await db.records("aiExplanations").filter(row => row.id.startsWith(prefix) && suffixes.some(suffix => row.id.endsWith(suffix))).toArray();
    return suiting(rows, key, chart);
  },
  /**
   * Asks the model, checks every number against the facts (one retry naming the stray numbers), saves the result and
   * returns it with its cost. A reply that still invents numbers is never returned.
   */
  async explain(options: { key: string; facts: ExplainFacts; provider: AiProvider; tier: AiTier }) {
    const allowed = factNumbers(options.facts);
    try {
      const result = await runTask({
        task: "explain_hand", provider: options.provider, tier: options.tier,
        system: EXPLAIN_SYSTEM, prompt: explainPrompt(options.facts), schema: explanationSchema,
        check: data => { const bad = checkNumbers(textOf(data), allowed); return bad.length ? `${STRAY_NUMBERS}${bad.join(", ")}` : null; },
        retryNote: explainRetryNote,
      });
      const now = Date.now();
      const actual = modelInfo(result.model), chart = options.facts.strategyChart?.chart;
      const record = aiExplanationSchema.parse({
        id: savedId(options.key, result.provider, actual?.id ?? result.model, chart ?? "none"), createdAt: now, updatedAt: now, deletedAt: null,
        provider: result.provider, model: result.model, tier: actual?.tier ?? options.tier, promptVersion: EXPLAIN_PROMPT_VERSION, chart: chart ?? null,
        explanation: { ...result.data, commonMistake: result.data.commonMistake?.trim() ? result.data.commonMistake : null },
        inputTokens: result.inputTokens, outputTokens: result.outputTokens, estCost: result.cost,
      });
      await db.records("aiExplanations").put(record);
      return { record, calls: result.calls };
    } catch (error) {
      if (error instanceof AiError && error.kind === "invalid_output" && error.message.startsWith(STRAY_NUMBERS)) {
        throw new AiError("invalid_output", "The explanation didn't match the engine's numbers, so it isn't shown. Try again or try another model.");
      }
      throw error;
    }
  },
};
