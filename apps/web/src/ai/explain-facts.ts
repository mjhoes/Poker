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

/** A share or multiple of the bet in the facts: what something costs (a gap between two holds too) or is worth, and the hands it is about, if only some. */
type BetFigure = { /** "either": what one final hand adds or takes. */ kind: "cost" | "worth" | "either" | "return"; /** A cost of one mistake, or spread over every bet. */ per: "mistake" | "all" | null; unit: "%" | "×"; figure: string; hands: readonly string[] };

/**
 * Figures given a unit, or said to be something, the facts don't make them. The facts mix percentages, multiples of the bet,
 * pays in credits and plain counts, so "14.7 credits" for 14.7%, or "12% of your bets" for 12 mistakes, would pass
 * `checkNumbers`. Each unit has its own figures, and a figure counts only as what its field says it is:
 * - a percentage must be one the facts write with "%", and a multiple of the bet one they write with "×";
 * - a share "of your bet" must be one of their costs, worths or returns, never an accuracy. One said to be a cost, a loss or a gap must
 *   be a cost, one said to be a worth a worth, and what one mistake costs isn't what all of them do. The cost or worth of one
 *   hand counts only where that hand is named;
 * - credits and coins are a hand's pay, or the size of the bet where the text speaks of the bet ("at 5 coins");
 * - money is the denomination a report is for, where the text speaks of that ("your 25¢ hands").
 * It reads the words around a figure, not the meaning, so it is a guard and no proof: it can refuse an unusual true sentence,
 * and a figure of the right kind can still be given to the wrong hold or hand. The engine's own figures stand beside the text.
 */
export function checkUnits(text: string, facts: unknown): string[] {
  const percents: string[] = [], times: string[] = [], ofBet: BetFigure[] = [], bets: number[] = [], pays: { hand: string; pay: number }[] = [], money: (number | null)[] = [];
  const visit = (node: unknown, key = "", hands: readonly string[] = []) => {
    if (typeof node === "number") { if (/coins/i.test(key)) bets.push(node); }
    else if (typeof node === "string") {
      const kind = /difference/i.test(key) ? "either" : /cost|moreby/i.test(key) ? "cost" : /worth|value/i.test(key) ? "worth" : /return/i.test(key) ? "return" : null;
      for (const [unit, pattern, found] of [["%", PERCENT, percents], ["×", MULTIPLE, times]] as const) for (const [, figure] of node.matchAll(pattern)) {
        found.push(figure);
        if (kind) ofBet.push({ kind, per: /permistake/i.test(key) ? "mistake" : /ofmistakes|ofallbets/i.test(key) ? "all" : null, unit, figure, hands });
      }
      money.push(...[...node.matchAll(MONEY)].map(match => dollarCents(match[0])));
    }
    else if (Array.isArray(node)) node.forEach(item => visit(item, key, hands));
    else if (node && typeof node === "object") {
      const fields = node as Record<string, unknown>, named = [fields.hand, fields.bestHold, fields.youHeld].filter(name => typeof name === "string").map(inDigits);
      for (const [name, value] of Object.entries(fields)) {
        if (/credits/i.test(name) && typeof value === "number") pays.push({ hand: named[0] ?? "", pay: value });
        visit(value, name, named.length ? named : hands);
      }
    }
  };
  visit(facts);
  const isOne = (figure: string, allowed: readonly string[]) => !checkNumbers(figure, factNumbers(allowed)).length;
  const digits = inDigits(text);
  /** The figures `pattern` finds that aren't `right`, given the sentence around each and the two before it. */
  const foreign = (pattern: RegExp, right: (match: RegExpMatchArray, before: string, after: string, previous: string) => boolean) => [...digits.matchAll(pattern)].filter(match => {
    const at = match.index ?? 0, sentences = digits.slice(0, at).split(SENTENCE_END), after = digits.slice(at + match[0].length).split(SENTENCE_END)[0];
    return !right(match, sentences.at(-1)!, after, sentences.slice(-3, -1).join(" "));
  });
  const isOfBet = (unit: "%" | "×", figure: string, before: string, after: string, previous: string) => {
    const said = saidOfBet(before, after, unit);
    if (!said) return true;
    const per = PER_ALL.test(after) ? "all" : PER_MISTAKE.test(after) || PER_MISTAKE.test(before) ? "mistake" : null;
    return ofBet.some(fact => fact.unit === unit && (said === "either" || fact.kind === "either" || fact.kind === said) && !(per && fact.per && fact.per !== per)
      && isOne(figure, [fact.figure]) && isAbout(`${previous} ${before} ${after}`, fact.hands));
  };
  return [
    ...foreign(PERCENT, (match, ...around) => isOne(match[1], percents) && isOfBet("%", match[1], ...around)),
    ...foreign(TIMES, (match, ...around) => { const figure = match[1] ?? match[2]; return isOne(figure, times) && isOfBet("×", figure, ...around); }),
    ...foreign(CREDITS, (match, before, after) => {
      const figure = Number(match[1].replace(/,/g, ""));
      return bets.includes(figure) && isBetSize(before, after) || pays.some(({ hand, pay }) => pay === figure && isPay(before, after, hand));
    }),
    ...foreign(MONEY, (match, before, after) => { const cents = dollarCents(match[0]); return cents !== null && money.includes(cents) && isBetSize(before, after); }),
  ].map(match => match[0].trim());
}
/** Figures in words count too: "twelve percent" is "12 percent". */
const inDigits = (text: string) => text.replace(NUMBER_WORDS, phrase => String(wordsValue(phrase)));
const SENTENCE_END = /[.!?;](?=\s|$)|\n/;
const COST_WORDS = "cost(?:s|ing)?|los(?:e|es|ing|s|ses|t)|giv(?:e|es|en|ing)\\s+up|gave\\s+up|worth";
/** The figure that follows is what something costs or is worth: "cost you about ", "a loss of ". */
const COST_LEAD = new RegExp(`\\b(?:${COST_WORDS})\\b([^,:;%()\\d]{0,40})$`, "i");
const GAP_WORDS = "gap|difference|advantage|edge|leak|(?:throw(?:s|n|ing)?|threw)\\s+away|wast(?:e|es|ed|ing)|sacrific(?:e|es|ed|ing)|set(?:s|ting)?\\s+you\\s+back|leav(?:e|es|ing)|penalty|(?:ahead|behind|better|worse|more|less|short)\\s+by";
/** "56.3% of your bet": a share of the bet, whatever the words before it. */
const OF_BET_AFTER = /^\s*(?:of\s+)?(?:(?:all|your|the|each|every|a)\s+)*(?:bets?|wagers?|stakes?)\b|^\s*of\s+(?:everything|all|what)\s+(?:you|was|is)\b/i;
/** Of all bets, or of one: "1.225% of your bets", "8.2% of your bet each time". */
const PER_ALL = /^\s*of\s+(?:(?:all|your|the)\s+)*bets\b(?!\s+(?:each|per)\b)|^[^,;:%]*\b(?:overall|in\s+(?:all|total))\b|^\s*of\s+(?:everything|what|all)\b/i;
const PER_MISTAKE = /\b(?:each|every|per)\s+(?:time|mistake|miss|error|one)\b|\bone\s+(?:mistake|miss|error)\b|\b(?:each|apiece)\s*$/i;
/** "56.3% of your bet more", "56.3% of your bet is lost": a gap or a loss, whatever the words before it. */
const GAP_AFTER = /^\s*(?:of\s+(?:your|the)\s+bets?\s+|your\s+bets?\s+)?(?:more|less|better|worse|extra|ahead|behind|(?:is|are|was|gets?)\s+(?:lost|gone|wasted|given\s+up|thrown\s+away|what\s+[^,;:%]{1,40}\bcosts?\b))\b/i;
/** "lost on 22.5% of decisions": a share of something other than the bet. */
const SHARE_AFTER = /^\s*(?:accura|right|correct|wrong|mistake|error|miss|of\s+(?:(?:your|the|these|all|first)\s+)*(?:decisions|hands|draws|answers|time)\b)/i;
/** What the text says a share or multiple of the bet is, by the nearest word before it. "either": of the bet, but not which. Null: not of the bet, or not said. */
function saidOfBet(before: string, after: string, unit: "%" | "×"): "cost" | "worth" | "either" | null {
  if (SHARE_AFTER.test(after)) return null;
  if (GAP_AFTER.test(after)) return "cost";
  const ofBet = unit === "×" || OF_BET_AFTER.test(after), unsure = ofBet ? "either" : null;
  const word = [...before.matchAll(new RegExp(`\\b(?:${GAP_WORDS}|${COST_WORDS}${unit === "×" ? "|mistakes?|errors?|miss(?:es)?" : ""})\\b`, "gi"))].at(-1);
  if (!word) return unsure;
  const between = before.slice(word.index + word[0].length);
  // Another figure or clause may stand between them; only "of your bet" ties a figure to a word that far back.
  if (/[%()\d]/.test(between) || between.length > 60 || /\b(?:accura\w*|returns?|wins?|pays?|to|from|at|with|on(?!\s+average)|in|when|while)\b/i.test(between) || !ofBet && /[,:;]/.test(between)) return unsure;
  return /^worth$/i.test(word[0]) && !/\b(?:more|less|better|extra|additional|another)\b/i.test(between) ? "worth" : "cost";
}
/** Whether the text names one of the hands (any, when there are none), by the word a hand is known by: "flush draws" for "4 to a Flush". */
function isAbout(text: string, hands: readonly string[]) {
  const said = text.toLowerCase().replace(/\b(?:trips|quads)\b/g, "kind").replace(/\bboats?\b/g, "house");
  const names = (hand: string) => {
    const own = hand.toLowerCase(), pair = own.match(/^(low|high) pair/)?.[1];
    // "The pair" may be either; "a low pair" isn't a high one.
    if (pair) return said.includes("pair") && (said.includes(`${pair} pair`) || !said.includes(pair === "low" ? "high pair" : "low pair"));
    if (/ or better$/.test(own) && said.includes("high pair")) return true;
    const words = own.match(/^2 pair|royal|flush|straight|house|kind|pair|jack|deuce|ace|king|queen/g);
    return !words || words.some(word => said.includes(word));
  };
  return !hands.length || hands.some(names);
}
/** What makes a figure an amount won or lost, whatever comes before it: "5 coins each", "25¢ per mistake". */
const AMOUNT_AFTER = /^\s*(?:each(?!\s+(?:line|hand|deal))|apiece|lost|gone|more|less|extra|better|worse|behind|ahead|down|short|of\s+value|in\s+(?:value|mistakes)|on\s+average|(?:per|a|an|every|for\s+(?:each|every))\s+(?:mistake|error|miss))\b/i;
/** The text speaks of how much is bet: "at 5 coins", "a bet of 5 coins", "your 5-coin hands", "25¢ games". */
const isBetSize = (before: string, after: string) => !AMOUNT_AFTER.test(after) && (
  /\b(?:at|with|on|bet(?:s|ting)?|play(?:s|ing|ed)?|wager(?:s|ing|ed)?|(?:bet|wager|stake|size|denomination)\s+(?:of|is))\s+(?:(?:a|the|your|all|max|full)\s+)*$/i.test(before)
  || !COST_LEAD.test(before) && /^[\s-]*(?:only\b|per\s+(?:line|coin)\b|a\s+line\b|bets?\b|hands?\b|games?\b|machines?\b|play\b|denominations?\b|credits?\b|level\b|tables?\b|sessions?\b|drills?\b)/i.test(after));
/** The text speaks of what `hand` pays: the nearest such word before the figure is about paying, or the hand is what's named ("the 4,000-credit royal"). */
function isPay(before: string, after: string, hand: string) {
  if (AMOUNT_AFTER.test(after)) return false;
  const last = [...before.matchAll(new RegExp(`\\b(?:(pay(?:s|ing|out|outs|off|offs)?|paid|prizes?|jackpots?|wins?|winning|returns?|collects?)|${COST_WORDS}|values?|average|expect(?:s|ed)?|gains?|adds?|gap|difference|mistakes?|errors?)\\b`, "gi"))].at(-1);
  if (last?.[1] || /\b(?:sure|certain|guaranteed)\s+$/i.test(before) || !COST_LEAD.test(before) && /^\s*(?:pay(?:out|off|day|s)?|prize|jackpot)\b/i.test(after)) return true;
  const name = `\\b${(/royal/i.test(hand) ? hand.replace(/ Flush$/, "") : hand).replace(/[^\w ]/g, "\\$&")}`;
  if (!last || new RegExp(`^[\\s-]*${name}`, "i").test(after)) return new RegExp(name, "i").test(`${before} ${after}`);
  // "A royal is worth 4,000 credits", but never "the best hold is worth 5 credits".
  return /^worth$/i.test(last[0]) && new RegExp(`${name}(?:\\s+flush)?(?:,|\\s+is|\\s+are)?\\s*$`, "i").test(before.slice(0, last.index));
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
