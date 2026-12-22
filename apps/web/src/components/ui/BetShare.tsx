import { grouped } from "../UiHelpers";
import { dollarsFor } from "./CoinAmount";

/*
 * What a mistake costs and what a hold is worth, as players read it: a percentage of the bet, dollars beside it. Saved
 * records and the engine keep credits; this only converts them for the screen. Machine amounts (bets, pays, wins,
 * credits, wallets) stay in credits: see CoinAmount.
 */

/** Credits closer than this are the same value to the engine; anything less is rounding noise, so it reads 0%. */
const NOISE = 1e-9;

export interface ShareFormat {
  /** Decimals; "fine" keeps two significant digits (at most four decimals), for costs spread over every hand. */ digits?: number | "fine";
  /** Adds "+" to a gain (a loss always has its "−"). */ signed?: boolean;
  /** "14.7% of your bet" rather than "14.7%"; "bets" for a cost over many hands: "3.9% of your bets". */ long?: boolean | "bets";
  /** Always as bets ("0.7×"), for a value listed or compared with one of 1,000% or more: see `oneUnit`. */ inBets?: boolean;
}

/**
 * `credits` as a share of a bet of `coins` (both per line, or both for every line): "14.7%". From 1,000% it reads as
 * bets: "19.4 × your bet", "19.4×" in cells. A real amount too small for its decimals reads "<0.1%", never 0%.
 */
export function betShare(credits: number, coins: number, { digits = 1, signed = false, long = false, inBets = false }: ShareFormat = {}) {
  const yours = long === "bets" ? "your bets" : "your bet", ending = long ? ` of ${yours}` : "", times = long ? `\u00a0× ${yours}` : "×";
  if (Math.abs(credits) < NOISE) return inBets ? `0${times}` : `0%${ending}`;
  const sign = credits < 0 ? "−" : signed ? "+" : "";
  const percent = Math.abs(credits) / coins * 100;
  if (inBets) {
    const places = digits === "fine" ? 2 : digits, shown = (percent / 100).toFixed(places);
    return Number(shown) === 0 ? `${sign}<${(10 ** -places).toFixed(places)}${times}` : `${sign}${grouped(percent / 100, places)}${times}`;
  }
  const places = digits === "fine" ? Math.min(4, Math.max(1, 1 - Math.floor(Math.log10(percent)))) : digits;
  const shown = percent.toFixed(places);
  if (Number(shown) === 0) return `${sign}<${(10 ** -places).toFixed(places)}%${ending}`;
  if (Number(shown) >= 1000) return `${sign}${grouped(percent / 100, 1).replace(/\.0$/, "")}${times}`;
  return `${sign}${shown}%${ending}`;
}

/**
 * One unit for the values of holds shown together, and for the parts that make them up: all as bets when the largest is
 * 1,000% or more. The gap between two holds doesn't take it: that is a cost, and reads as the verdict writes it
 * (`betShare` alone), so 5.7% of the bet never reads "0.1×".
 */
export const oneUnit = (values: readonly number[], coins: number) => ({ inBets: betShare(Math.max(0, ...values), coins).endsWith("×") });
/** The same, for the parts of two holds compared: bets there take two decimals, because most parts are small. */
export const comparedUnit = (values: readonly number[], coins: number): ShareFormat => oneUnit(values, coins).inBets ? { inBets: true, digits: 2 } : {};
/** How a ranked list shows its holds: in one unit, with one decimal, or as many more as tell apart holds worth different amounts (two for a percentage, four for bets, the same precision). */
export function rankedShares(values: readonly number[], coins: number): ShareFormat {
  const unit = oneUnit(values, coins), most = unit.inBets ? 4 : 2, sorted = [...values].sort((a, b) => a - b);
  const same = (digits: number) => sorted.some((value, index) => index > 0 && value - sorted[index - 1] > NOISE
    && betShare(value, coins, { ...unit, digits }) === betShare(sorted[index - 1], coins, { ...unit, digits }));
  let digits = 1;
  while (digits < most && same(digits)) digits++;
  return { ...unit, digits };
}

/** The share with its dollars beside it, when the denomination is known: "14.7% of your bet ($0.73)". */
export function BetShare({ credits, coins, denominationCents, lines = 1, ...format }: ShareFormat & {
  credits: number; coins: number; denominationCents: number | null; /** The dollars cover this many lines; the share is the same on each. */ lines?: number;
}) {
  return <span className="coin-amount">
    <span className="coin-amount-credits">{betShare(credits, coins, format)}</span>
    {denominationCents !== null && <>{" "}<span className="coin-amount-dollars">({dollarsFor(credits * lines, denominationCents)})</span></>}
  </span>;
}
