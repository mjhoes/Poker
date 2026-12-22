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
  /** "14.7% of your bet" rather than "14.7%". */ long?: boolean;
}

/**
 * `credits` as a share of a bet of `coins` (both per line, or both for every line): "14.7%". From 1,000% it reads as
 * bets: "19.4 × your bet", "19.4×" in cells. A real amount too small for its decimals reads "<0.1%", never 0%.
 */
export function betShare(credits: number, coins: number, { digits = 1, signed = false, long = false }: ShareFormat = {}) {
  const ending = long ? " of your bet" : "";
  if (Math.abs(credits) < NOISE) return `0%${ending}`;
  const sign = credits < 0 ? "−" : signed ? "+" : "";
  const percent = Math.abs(credits) / coins * 100;
  const places = digits === "fine" ? Math.min(4, Math.max(1, 1 - Math.floor(Math.log10(percent)))) : digits;
  const shown = percent.toFixed(places);
  if (Number(shown) === 0) return `${sign}<${(10 ** -places).toFixed(places)}%${ending}`;
  if (Number(shown) >= 1000) return `${sign}${grouped(percent / 100, 1).replace(/\.0$/, "")}${long ? "\u00a0× your bet" : "×"}`;
  return `${sign}${shown}%${ending}`;
}

/** Decimals for a ranked list: one, or two for the whole list when holds worth different amounts would read the same. */
export function shareDigits(values: readonly number[], coins: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.some((value, index) => index > 0 && value - sorted[index - 1] > NOISE && betShare(value, coins) === betShare(sorted[index - 1], coins)) ? 2 : 1;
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
