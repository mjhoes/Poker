import type { HoldComparison } from "../table/hold-breakdown";
import { oneIn } from "../table/hold-breakdown";
import { maskIndexes, shortCard } from "../table/cards";
import { betShare, comparedUnit } from "../components/ui/BetShare";
import type { LadderTier } from "../worker/engine-api";

/*
 * Grounded explanations: the model receives only the engine's numbers (these facts) and must not add any. Pure and unit
 * tested; `checkNumbers` is the client-side guard that every number in the reply appears here.
 */

/** 2: worth and costs are percentages of the bet. Version 1 gave them in credits, so its saved texts are no longer found. */
export const EXPLAIN_PROMPT_VERSION = 2;

export interface ExplainInput {
  hand: readonly number[]; gameName: string; payTableName: string; coins: number;
  best: { mask: number; name: string };
  other: { mask: number; name: string; role: "Your hold" | "The runner-up" | "This hold" };
  comparison: HoldComparison;
  /** The engine's own one-sentence summary (`comparisonSummary`). */ summary: string;
  /** The strategy chart's line for this hand, when the table's charts are available (max bet only). */
  chart?: { chart: LadderTier; line: number; of: number; rule: string; agreesWithBestHold: boolean };
}

const holdCards = (hand: readonly number[], mask: number) => maskIndexes(mask).map(index => shortCard(hand[index])).join(" ") || "nothing (draw five new cards)";

/** The data the model is given, as plain JSON-ready values (all figures already formatted the way the app shows them). */
export function explainFacts(input: ExplainInput) {
  const { comparison: c, coins } = input;
  // The units the breakdown beside it uses: one for both holds and their parts, and the gap as the verdict writes it.
  const unit = comparedUnit([c.a.ev, c.b.ev], coins), worth = (credits: number) => betShare(credits, coins, { ...unit, long: true });
  return {
    game: input.gameName,
    payTable: input.payTableName,
    betCoinsPerLine: input.coins,
    hand: input.hand.map(shortCard),
    bestHold: { keep: holdCards(input.hand, input.best.mask), name: input.best.name, worth: worth(c.a.ev), possibleDraws: c.a.drawCount, winsOn: `${(c.a.winProbability * 100).toFixed(1)}% of draws` },
    comparedHold: { who: input.other.role, keep: holdCards(input.hand, input.other.mask), name: input.other.name, worth: worth(c.b.ev), possibleDraws: c.b.drawCount, winsOn: `${(c.b.winProbability * 100).toFixed(1)}% of draws` },
    bestHoldIsWorthMoreBy: betShare(c.delta, coins, { long: true }),
    finalHands: c.rows.map(row => ({
      hand: row.name, paysCreditsAtThisBet: row.a.pay,
      bestHold: { chance: oneIn(row.a.count, c.a.drawCount), value: betShare(row.a.ev, coins, unit) },
      comparedHold: { chance: oneIn(row.b.count, c.b.drawCount), value: betShare(row.b.ev, coins, unit) },
      difference: betShare(row.delta, coins, { ...unit, signed: true }),
      deciding: c.decisive.includes(row.rank),
    })),
    engineSummary: input.summary,
    ...(input.chart ? { strategyChart: input.chart } : {}),
    units: `Worth, value and difference are percentages of the bet (${coins} coin${coins === 1 ? "" : "s"} per line), or "×" (times the bet) for very large ones; value = chance × pay. Only pays are in credits.`,
  };
}
export type ExplainFacts = ReturnType<typeof explainFacts>;

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

/** Every number written in the facts (card ranks, pays, chances, values, counts inside names such as "4 to a Flush"). */
export function factNumbers(facts: unknown): number[] {
  const found = new Set<number>();
  const visit = (node: unknown) => {
    if (typeof node === "number") found.add(node);
    else if (typeof node === "string") for (const match of node.match(NUMBER) ?? []) found.add(Number(match.replace(/,/g, "")));
    else if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object") Object.values(node).forEach(visit);
  };
  visit(facts);
  return [...found];
}

const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1_000_000 };
const NUMBER_WORD = `(?:${[...UNITS, ...TENS.filter(Boolean), ...Object.keys(SCALES)].join("|")})`;
const NUMBER_WORDS = new RegExp(`\\b${NUMBER_WORD}(?:(?:[\\s-]+|[\\s-]+and[\\s-]+)${NUMBER_WORD})*\\b`, "gi");
/** Claims of proportion the model would have to calculate: "twice", "half", "three times as likely". */
const RATIOS = /\b(?:twice|thrice|triple|half|halves|quarter|(?:\d+|[a-z]+)\s+times\s+(?:as|more|less|the))\b/gi;

function wordsValue(phrase: string) {
  let total = 0, current = 0;
  for (const word of phrase.toLowerCase().split(/[\s-]+/).filter(item => item && item !== "and")) {
    if (UNITS.includes(word)) current += UNITS.indexOf(word);
    else if (TENS.includes(word)) current += TENS.indexOf(word) * 10;
    else if (word === "hundred") current = (current || 1) * 100;
    else { total += (current || 1) * SCALES[word]; current = 0; }
  }
  return total + current;
}

/**
 * The numbers in `text` that the facts don't contain. Accepted: the same number however it is formatted ("1,081",
 * "100.0" vs "100"), or a fact shown with fewer decimals ("3.8" for 3.83, never a whole number rounded from a decimal).
 * Numbers written as words count too ("ninety-nine percent"), except small counts of cards ("keep two cards", zero to
 * five) that are not percentages. Ratio words ("twice", "three times as likely") are always rejected: the facts state
 * no ratios in words (a very large worth reads "19.4 × your bet"), so any such claim was calculated by the model.
 */
export function checkNumbers(text: string, allowed: readonly number[]): string[] {
  const bad: string[] = [];
  const isFact = (n: number, decimals = 0) => allowed.some(fact => Math.abs(fact - n) < 1e-9 || (decimals > 0 && Math.abs(Number(fact.toFixed(decimals)) - n) < 1e-9));
  const flag = (raw: string) => { if (!bad.includes(raw)) bad.push(raw); };
  for (const raw of text.match(NUMBER) ?? []) {
    const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
    if (!isFact(Number(raw.replace(/,/g, "")), decimals)) flag(raw);
  }
  for (const match of text.matchAll(NUMBER_WORDS)) {
    const value = wordsValue(match[0]);
    const percent = /^\s*(?:percent|per cent|%)/i.test(text.slice((match.index ?? 0) + match[0].length));
    if (!isFact(value) && (percent || value > 5)) flag(match[0]);
  }
  for (const match of text.matchAll(RATIOS)) flag(match[0]);
  return bad;
}

/**
 * Figures given a unit the facts don't give them. The facts mix percentages, multiples of the bet, pays in credits and
 * plain counts, so "14.7 credits" for 14.7%, or "12% of your bets" for 12 mistakes, would pass `checkNumbers`. Each unit
 * has its own figures: a percentage must be one the facts write with "%", a multiple of the bet one they write with "×",
 * credits or coins one they name so, and money a sum they state (the denomination a report is for).
 */
export function checkUnits(text: string, facts: unknown): string[] {
  const percents: string[] = [], times: string[] = [], credits: string[] = [], money: (number | null)[] = [];
  const visit = (node: unknown, key = "") => {
    if (typeof node === "number") { if (/credits|coins/i.test(key)) credits.push(String(node)); }
    else if (typeof node === "string") {
      for (const [found, pattern] of [[percents, PERCENT], [times, MULTIPLE], [credits, CREDITS]] as const) found.push(...[...node.matchAll(pattern)].map(match => match[1]));
      money.push(...[...node.matchAll(MONEY)].map(match => dollarCents(match[0])));
    }
    else if (Array.isArray(node)) node.forEach(item => visit(item, key));
    else if (node && typeof node === "object") for (const [name, value] of Object.entries(node)) visit(value, name);
  };
  visit(facts);
  // Figures in words count too: "twelve percent".
  const digits = text.replace(NUMBER_WORDS, phrase => String(wordsValue(phrase)));
  const foreign = (pattern: RegExp, allowed: readonly string[]) => [...digits.matchAll(pattern)].filter(match => checkNumbers(match[1] ?? match[2], factNumbers(allowed)).length);
  return [...foreign(PERCENT, percents), ...foreign(TIMES, times), ...foreign(CREDITS, credits),
    ...[...digits.matchAll(MONEY)].filter(match => { const cents = dollarCents(match[0]); return cents === null || !money.includes(cents); })].map(match => match[0].trim());
}
const PERCENT = /(\d[\d,]*(?:\.\d+)?)[\s-]*(?:%|percent(?:age points?)?\b|per cent\b)/gi;
/** "19.4×", "19.4x", "19.4 times your bet", "19.4 bets"; whole "7 times" and "240 bets" are counts. */
const TIMES = /(\d[\d,]*(?:\.\d+)?)[\s-]*(?:×|x\b|times\s+(?:[a-z]+\s+){0,3}(?:bets?|wagers?|stakes?)\b)|(\d[\d,]*\.\d+)[\s-]*(?:times|bets?)\b/gi;
/** As the facts write a multiple of the bet: "19.45×", "19.4 × your bet". */
const MULTIPLE = /(\d[\d,]*(?:\.\d+)?)\s*×/g;
const CREDITS = /(\d[\d,]*(?:\.\d+)?)[\s-]*(?:of\s+(?:your|the)\s+)?(?:credits?|coins?)\b/gi;
const MONEY = /(?:[$€£]|\b(?:usd|eur|gbp))\s*\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?[\s-]*(?:[$€£¢]|dollars?\b|cents?\b|bucks?\b|usd\b|eur\b|gbp\b)/gi;
/** A sum in cents, so "25¢", "25 cents" and "$0.25" are one figure and "$25" another; null for other currencies, which no fact uses. */
const dollarCents = (sum: string) => /[€£]|eur|gbp/i.test(sum) ? null : Math.round(Number(sum.match(NUMBER)![0].replace(/,/g, "")) * (/¢|cent/i.test(sum) ? 1 : 100) * 1000) / 1000;

const STRAY_NUMBERS = "Numbers not in the DATA: ", WRONG_UNITS = "Figures not in the DATA's units: ";
/** What is wrong with a reply's figures, or null: the one check Explain and the coach share. */
export function figureProblem(text: string, facts: unknown): string | null {
  // "19.45 times the bet" is how the facts' own units line reads "19.45×", not a ratio the model worked out.
  const multiples = factNumbers([...JSON.stringify(facts).matchAll(MULTIPLE)].map(match => match[1]));
  const plain = text.replace(/(\d[\d,]*(?:\.\d+)?)\s+times the (?=(?:bet|wager|stake)\b)/gi, (phrase, figure: string) => checkNumbers(figure, multiples).length ? phrase : `${figure} × the `);
  const bad = checkNumbers(plain, factNumbers(facts)), units = checkUnits(text, facts);
  return bad.length ? `${STRAY_NUMBERS}${bad.join(", ")}` : units.length ? `${WRONG_UNITS}${units.join(", ")}` : null;
}
/** Whether a reply failed for its figures, rather than for being malformed. */
export const isFigureProblem = (message: string) => message.startsWith(STRAY_NUMBERS) || message.startsWith(WRONG_UNITS);

export const EXPLAIN_SYSTEM = [
  "You are a friendly video poker coach. You explain why one hold is better than another, for a player learning",
  "perfect strategy, in plain English.",
  "",
  "Use only the numbers in the DATA you are given, written the same way and in the same units: what a hold is worth is a",
  "percentage of the bet, or \"× your bet\" only where the DATA says ×, never credits. Never calculate, estimate or round to a new number, and",
  "never mention money or dollars. You may describe numbers in words (\"about one draw in twelve\") only by",
  "quoting the DATA's own figure alongside. Refer to holds by the cards kept or by their names.",
  "",
  "Write:",
  "- summary: one sentence saying which hold is better and the main reason.",
  "- why: two or three sentences on which final hands make the difference and why (small chance of a big pay, or",
  "  larger chance of a small pay). Name the deciding hands.",
  "- howToRemember: one short, memorable rule of thumb a player can recall at the machine. Prefer no numbers here.",
  "- commonMistake: one sentence on the tempting mistake this hand invites, or null if there isn't a typical one.",
  "",
  "If the DATA has a strategyChart, it is the line of a memorizable strategy chart that picks this hand's hold: mention",
  "it in howToRemember by the DATA's chart name (e.g. \"On the Beginner chart, line 9: Two pair\"). If agreesWithBestHold is false, say the chart",
  "simplifies this hand and the best hold is still the one to play.",
].join("\n");

export function explainPrompt(facts: ExplainFacts) {
  return `DATA (computed by the strategy engine):\n${JSON.stringify(facts, null, 2)}\n\nExplain why the best hold beats the compared hold.`;
}

export const explainRetryNote = (problem: string) =>
  `Your previous reply had a problem. ${problem}. Rewrite it using only figures that appear in the DATA, exactly as written there.`;

/** Identifies one comparison, so its explanation is saved and found again. */
export function comparisonKey(input: { hand: readonly number[]; paytableId: string; coins: number; bestMask: number; otherMask: number }) {
  return `${input.hand.join(".")}|${input.paytableId}|${input.coins}|${input.bestMask}|${input.otherMask}`;
}
