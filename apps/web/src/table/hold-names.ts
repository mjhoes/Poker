import { chartTerms, describeExtraCards, describeLabel, extraCards } from "@perfect-draw/engine";
import type { HeldExtras } from "@perfect-draw/shared";

type FamilyId = Parameters<typeof describeLabel>[1];
const rankText = (rank: string) => rank === "T" ? "10" : rank;

export const gradeLabel = (label: string, familyId: string) => {
  try { return describeLabel(label, familyId as FamilyId); }
  catch { return label; }
};

/** What the terms in these labels' names mean. A label the engine doesn't know is shown as it is, so it explains nothing. */
export const explainTerms = (labels: readonly string[], familyId: string, options?: Parameters<typeof chartTerms>[2]) =>
  chartTerms(labels.flatMap(label => label.split(" / ")).filter(label => gradeLabel(label, familyId) !== label), familyId as FamilyId, options);

/**
 * A hold's name short enough for one line on a phone: "2 to a Royal (K–J)", "Unsuited KQJ", "4 to an Inside Straight".
 * The cards are always shown beside it, so the chart's refinements (penalty cards, high-card counts) are left out.
 * A grouped label ("A / B") is named by its first part.
 */
export function shortHoldName(label: string, familyId: string): string {
  const first = label.split(" / ")[0];
  const base = first.split("|")[0].replace(/^D[0-4]_/, "");
  const royal = base.match(/^2RF_([2-9TJQKA]{1,2})$/);
  if (royal) return `2 to a Royal (${[...royal[1]].map(rankText).join("–")})`;
  const other = base.match(/^OTHER_([1-4])$/);
  if (other) return other[1] === "1" ? "Other single card" : `Other ${other[1]} cards`;
  let name: string;
  try { name = describeLabel(first, familyId as FamilyId); }
  catch { return label; }
  for (let previous = ""; previous !== name;) { previous = name; name = name.replace(/ \([^()]*\)$/, ""); }
  return name;
}

/**
 * A hold's name from the cards it keeps. A label alone is the same with and without extra cards ("Low pair" for a pair
 * and for a pair with a kicker), so wherever the hold is known, name it with this: "Low pair + kicker".
 */
export const heldName = (label: string, mask: number, familyId: string, name = gradeLabel) =>
  name(label, familyId) + describeExtraCards(label, extraCards(label, mask));

/**
 * Two holds' short names, or, where those would read the same, the details that tell them apart too: "4 to an Inside
 * Straight (4 high cards)" and "(3 high cards)".
 */
export function namesApart(a: string, b: string, familyId: string): [string, string] {
  const short = [shortHoldName(a, familyId), shortHoldName(b, familyId)] as [string, string];
  if (short[0] !== short[1] || a === b) return short;
  const details = [a, b].map(label => gradeLabel(label, familyId).match(/ \(([^()]*)\)$/)?.[1].split("; ") ?? []);
  return [0, 1].map(at => {
    const own = details[at].filter(detail => !details[1 - at].includes(detail));
    return short[at] + (own.length ? ` (${own.join("; ")})` : "");
  }) as [string, string];
}

/** A confusion pair: labels, and the extra cards its mistakes held where that's known. */
export type NamedPair = { bestLabel: string; chosenLabel: string; extras?: HeldExtras };
/**
 * A pair's two holds, told apart by their extra cards: "Low pair" and "Low pair + kicker", or "+ extra cards" when its
 * mistakes kept different numbers of them. Two holds that would still read the same end in "(different cards)": an
 * older record that kept only labels, or mistakes that went both ways.
 */
export function pairNames(pair: NamedPair, familyId: string, name = gradeLabel): { best: string; chosen: string } {
  const side = (label: string, at: 0 | 1) => {
    const counts = new Set(pair.extras?.map(row => row[at]));
    return name(label, familyId) + (counts.size === 1 ? describeExtraCards(label, [...counts][0]) : counts.size && !counts.has(0) ? " + extra cards" : "");
  };
  const best = side(pair.bestLabel, 0), chosen = side(pair.chosenLabel, 1);
  return { best, chosen: pair.bestLabel === pair.chosenLabel && best === chosen ? `${chosen} (different cards)` : chosen };
}
