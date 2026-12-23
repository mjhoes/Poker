import type { ChartHoldValue } from "@perfect-draw/engine";
import { betShare, oneUnit } from "../components/ui/BetShare";
import type { LadderChart } from "../worker/engine-api";

/*
 * What a chart line's holds are worth (`chartLineValues` in the engine), in words: whole percentages of the bet, easy to
 * remember, or bets ("18.9×") from 1,000%. Values said together share one unit.
 */
type Line = Pick<LadderChart["lines"][number], "values">;
const format = (values: readonly number[], coins: number) => {
  const unit = oneUnit(values, coins);
  return (value: number) => betShare(value, coins, { ...unit, digits: unit.inBets ? 1 : 0 }).replace(/\.0×$/, "×");
};

/** For a list: "122%" and its usual range "115–128%", or no range when the hold is always, or as good as always, worth that. */
export function holdValueText(value: ChartHoldValue, coins: number) {
  const say = format([value.low, value.typical, value.high], coins), low = say(value.low), high = say(value.high);
  return { typical: say(value.typical), range: low === high ? null : `${low.replace(/[%×]$/, "")}–${high}` };
}

/** For a lesson: what the line is worth when it's the right play. Null for a line no deal practices. */
export function lineValueText({ values }: Line, coins: number) {
  const known = values.filter(value => value !== null);
  if (!known.length) return null;
  const bet = (text: string) => text.endsWith("×") ? `${text.slice(0, -1)} times your bet` : `${text} of your bet`;
  if (known.length === 1) {
    const [value] = known, say = format([value.low, value.typical, value.high], coins), low = say(value.low), high = say(value.high);
    return value.always ? `Always worth ${bet(say(value.typical))}.`
      : `Typically worth ${bet(say(value.typical))}.${low === high ? "" : ` Usual range: ${low} to ${high}.`}`;
  }
  const typical = known.map(value => value.typical), least = Math.min(...typical), most = Math.max(...typical), say = format([least, most], coins);
  return say(least) === say(most) ? `These holds are typically worth ${bet(say(least))}.`
    : `These holds are typically worth ${say(least).replace(/×$/, "")} to ${bet(say(most))}.`;
}
