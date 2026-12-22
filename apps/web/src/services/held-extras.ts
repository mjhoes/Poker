import { extraCards } from "@perfect-draw/engine";
import type { HeldExtras } from "@perfect-draw/shared";

/** One mistake's extra cards, from its saved labels and holds. */
export const extrasOf = (mistake: { bestLabel: string; bestMask: number; chosenLabel: string; chosenMask: number }): HeldExtras =>
  [[extraCards(mistake.bestLabel, mistake.bestMask), extraCards(mistake.chosenLabel, mistake.chosenMask)]];
/** Two sets of a pair's mistakes together; unknown when either is (an archive from before extras were kept). */
export const joinExtras = (a: HeldExtras, b: HeldExtras): HeldExtras =>
  a && b && [...a, ...b.filter(([best, chosen]) => !a.some(row => row[0] === best && row[1] === chosen))];
