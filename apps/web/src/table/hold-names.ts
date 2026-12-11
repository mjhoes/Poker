import { describeLabel } from "@perfect-draw/engine";

type FamilyId = Parameters<typeof describeLabel>[1];
const rankText = (rank: string) => rank === "T" ? "10" : rank;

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
