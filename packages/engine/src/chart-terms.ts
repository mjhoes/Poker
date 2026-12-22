import { describeLabel } from "./label-descriptions";
import type { GameFamilyId } from "./types";

export type ChartTermId = "type_1" | "type_2" | "type_3" | "open_ended" | "inside" | "high_cards" | "gaps" | "straight_patterns" |
  "low_end" | "no_low_end" | "flush_penalty" | "straight_penalty" | "no_penalty";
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
 * What the words in a chart line's name mean. Each says in words what describeHoldUnchecked (labels.ts) computes, and
 * tests/chart-terms.test.ts checks them against it over every hold, so change the two together.
 */
const DEFINITIONS: readonly Definition[] = [
  { id: "type_1", term: "Type 1", shown: /\btype 1\b/,
    meaning: "At least as many high cards (J, Q, K, A) as ranks missing between the three cards. Draws with an Ace, and 2-3-4, are type 2 instead.",
    example: "5♥ 6♥ 7♥ (none missing) or 8♥ 9♥ J♥ (10 missing, one high card)." },
  { id: "type_2", term: "Type 2", shown: /\btype 2\b/,
    meaning: "One high card (J, Q, K, A) fewer than the ranks missing between the three cards. Every draw with an Ace, and 2-3-4, is type 2 as well.",
    example: "5♥ 6♥ 8♥ (7 missing, no high card) or A♥ 3♥ 4♥." },
  { id: "type_3", term: "Type 3", shown: /\btype 3\b/,
    meaning: "Two ranks missing between the three cards, and no high card (J, Q, K, A).",
    example: "5♥ 7♥ 9♥ (6 and 8 missing)." },
  { id: "open_ended", term: "Open-Ended", shown: /\bOpen-Ended\b/,
    meaning: "Four ranks in a row, with room for another at either end.",
    example: "5-6-7-8: a 4 or a 9 completes it." },
  { id: "inside", term: "Inside", shown: /\bInside\b/,
    meaning: "Only one rank completes it, because one is missing in the middle or there's an Ace at one end.",
    example: "5-6-8-9 needs a 7, and J-Q-K-A needs a 10." },
  { id: "high_cards", term: "High cards", shown: /\bhigh cards?\b/,
    meaning: "How many of the cards you hold are Jacks, Queens, Kings or Aces: the ones that can make a high pair.",
    deuces: "How many of the cards you hold are Jacks, Queens, Kings or Aces.",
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
    meaning: "At least one of the straights your cards fit has a 2 in it: A-2-3-4-5 or 2-3-4-5-6. Twos are wild, so only a deuce can fill that spot.",
    example: "4♥ 5♥ 6♥ fits 2-3-4-5-6." },
  { id: "no_low_end", term: "No low-end pattern", shown: /\bno low-end pattern\b/,
    meaning: "None of the straights your cards fit has a 2 in it.",
    example: "6♥ 7♥ 8♥: the lowest straight it fits is 4-5-6-7-8." },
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

/** The terms these chart labels' printed names use, explained, in a fixed order; none when they use none. */
export function chartTerms(labels: readonly string[], familyId: GameFamilyId): ChartTerm[] {
  const names = labels.map(label => describeLabel(label, familyId));
  return DEFINITIONS.filter(({ shown }) => names.some(name => shown.test(name))).map(({ id, term, meaning, deuces, example }) =>
    ({ id, term, meaning: familyId === "deuces_wild" ? deuces ?? meaning : meaning, example }));
}
