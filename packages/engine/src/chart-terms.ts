import { describeLabel } from "./label-descriptions";
import type { GameFamilyId } from "./types";

export type ChartTermId = "type_1" | "type_2" | "type_3" | "open_ended" | "inside" | "high_cards" | "gaps" | "straight_patterns" |
  "low_end" | "no_low_end" | "flush_penalty" | "straight_penalty" | "no_penalty" | "penalty_cards";
export interface ChartTerm {
  readonly id: ChartTermId;
  /** As the chart writes it. */
  readonly term: string;
  readonly meaning: string;
  readonly example: string;
}
interface Definition {
  readonly id: ChartTermId;
  readonly term: string;
  /** Finds the term in a label's printed name (`describeLabel`), so a term is explained exactly when a chart shows it. */
  readonly shown: RegExp;
  readonly meaning: string;
  /** Deuces Wild's meaning, where deuces change it. */
  readonly deuces?: string;
  readonly example: string;
}

/*
 * What the words in a chart line's name mean. Each says in words what describeHoldUnchecked (labels.ts) computes.
 * tests/chart-terms.test.ts holds a copy of every text beside a check of what it says, run against the engine: change a
 * text here and there together, with its check.
 */
const DEFINITIONS: readonly Definition[] = [
  { id: "type_1", term: "Type 1", shown: /\btype 1\b/,
    meaning: "Count the ranks your three cards skip between lowest and highest: no more than the number of Jacks, Queens and Kings you hold. Draws with an Ace, and 2-3-4, are type 2 instead; royal draws (all 10 or higher) are listed separately.",
    example: "5♥ 6♥ 7♥ skips no rank. 8♥ 9♥ J♥ skips one (the 10) and has one Jack." },
  { id: "type_2", term: "Type 2", shown: /\btype 2\b/,
    meaning: "Your three cards skip one more rank between lowest and highest than they have Jacks, Queens and Kings. Any draw with an Ace, and 2-3-4, is type 2 as well; royal draws (all 10 or higher) are listed separately.",
    example: "5♥ 6♥ 8♥ skips one (the 7) and has no Jack, Queen or King. A♥ 3♥ 4♥ has an Ace." },
  { id: "type_3", term: "Type 3", shown: /\btype 3\b/,
    meaning: "Your three cards skip two ranks between lowest and highest, and have no Jack, Queen, King or Ace.",
    example: "5♥ 7♥ 9♥ skips the 6 and the 8." },
  { id: "open_ended", term: "Open-Ended", shown: /\bOpen-Ended\b/,
    meaning: "Four ranks in a row, with room for another at either end.",
    example: "5-6-7-8: a 4 or a 9 completes it." },
  { id: "inside", term: "Inside", shown: /\bInside\b/,
    meaning: "Only one rank completes it, because one is missing in the middle or there's an Ace at one end.",
    example: "5-6-8-9 needs a 7, and J-Q-K-A needs a 10." },
  { id: "high_cards", term: "High cards", shown: /\bhigh cards?\b/,
    meaning: "How many Jacks, Queens, Kings and Aces you hold: the cards that can make a high pair.",
    deuces: "How many Jacks, Queens, Kings and Aces you hold.",
    example: "10♥ J♥ Q♥ has 2 high cards." },
  { id: "gaps", term: "Gaps", shown: /\bgaps?\b/,
    meaning: "How many ranks are missing between the lowest and highest cards you hold. An Ace held with a 2, 3, 4 or 5 counts as low.",
    deuces: "How many ranks are missing between the lowest and highest cards you hold, leaving out deuces. An Ace held with a 3, 4 or 5 counts as low.",
    example: "5♥ 6♥ 8♥ has 1 gap (the 7)." },
  { id: "straight_patterns", term: "Straight patterns", shown: /\bstraight patterns?\b/,
    meaning: "How many different straights the cards you hold fit into.",
    deuces: "How many different straights the cards you hold fit into, leaving out deuces.",
    example: "5♥ 6♥ 7♥ has 3 straight patterns: 3-4-5-6-7, 4-5-6-7-8 and 5-6-7-8-9." },
  { id: "low_end", term: "Low-end draw", shown: /\blow-end draw\b/,
    meaning: "Leaving out any deuces you hold, your cards fit a straight that has a 2 in it: A-2-3-4-5 or 2-3-4-5-6. Twos are wild, so only a deuce can fill that spot.",
    example: "4♥ 5♥ 6♥ fits 2-3-4-5-6." },
  { id: "no_low_end", term: "No low-end pattern", shown: /\bno low-end pattern\b/,
    meaning: "Leaving out any deuces you hold, your cards don't fit any straight that has a 2 in it.",
    example: "6♥ 7♥ 8♥, with or without a deuce: the lowest straight they fit is 4-5-6-7-8." },
  { id: "flush_penalty", term: "Flush penalty", shown: /\bflush penalty\b/,
    meaning: "You're throwing away a card in the same suit as all the cards you hold, so fewer are left to make the flush. If the line names only this penalty, there's no straight penalty.",
    deuces: "You're throwing away a card in the same suit as all the cards you hold (deuces aside), so fewer are left to make the flush. If the line names only this penalty, there's no straight penalty.",
    example: "Holding K♥ Q♥ and throwing away 7♥." },
  { id: "straight_penalty", term: "Straight penalty", shown: /(?:\(|[;,\d] )straight penalty\b/,
    meaning: "You're throwing away a card that could have filled your straight, so fewer are left to make it. If the line names only this penalty, there's no flush penalty.",
    example: "Holding J♥ 10♥ and throwing away 8♣." },
  { id: "no_penalty", term: "No penalty cards", shown: /\bno (?:flush or straight )?penalty cards\b/,
    meaning: "None of the cards you're throwing away could have helped the cards you keep make a straight or a flush.",
    example: "Holding K♥ Q♥ and throwing away 8♠ 5♣ 3♦." },
];

/** For a page that prints the chart's tie-break rule (CHART_TIE_RULE), which speaks of penalty cards, whatever its lines say. */
const PENALTY_CARDS: Omit<Definition, "shown"> = { id: "penalty_cards", term: "Penalty cards",
  meaning: "Cards you throw away that could have helped the ones you keep: one of their suit (a flush penalty), or a rank their straight needs (a straight penalty).",
  deuces: "Cards you throw away that could have helped the ones you keep: one of their suit, deuces aside (a flush penalty), or a rank their straight needs (a straight penalty).",
  example: "If you hold K♥ Q♥, a 7♥ is a flush penalty and a 9♣ is a straight penalty." };

/**
 * The terms these chart labels' printed names use, explained, in a fixed order; none when they use none. With `tieBreak`,
 * for a page that prints the tie-break rule too: "Penalty cards" as well, unless a line's own penalty term is there.
 */
export function chartTerms(labels: readonly string[], familyId: GameFamilyId, { tieBreak = false } = {}): ChartTerm[] {
  const names = labels.map(label => describeLabel(label, familyId));
  const used: Omit<Definition, "shown">[] = DEFINITIONS.filter(({ shown }) => names.some(name => shown.test(name)));
  if (tieBreak && !used.some(({ id }) => id.endsWith("penalty"))) used.push(PENALTY_CARDS);
  return used.map(({ id, term, meaning, deuces, example }) => ({ id, term, meaning: familyId === "deuces_wild" ? deuces ?? meaning : meaning, example }));
}
