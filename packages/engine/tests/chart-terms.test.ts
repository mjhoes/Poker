import { describe, expect, it } from "vitest";
import { chartTerms, CHART_TIE_RULE, describeLabel, formatCard, GAME_FAMILIES, getCanonicalHands, parseCard, parseHand, refinementKey } from "../src";
import { describeHoldUnchecked } from "../src/labels";
import type { ChartTerm, ChartTermId, GameFamilyId, Hand } from "../src";

/*
 * The texts players read (src/chart-terms.ts), copied here in full, each beside `fits`: the same words as a check on the
 * cards alone. The first test fails when a text changes, so its check gets read again; the others compare the checks with
 * the names the engine gives real holds. The checks work on ranks as people read them (a list of the ten straights, not
 * the engine's bit masks).
 */
const RANKS = "23456789TJQKA";
const STRAIGHTS = ["A2345", "23456", "34567", "45678", "56789", "6789T", "789TJ", "89TJQ", "9TJQK", "TJQKA"];
const families = Object.keys(GAME_FAMILIES) as GameFamilyId[];
const rank = (card: number) => RANKS[card >> 2];
const suit = (card: number) => card & 3;

/** What the meanings talk about, worked out from the held cards; `countDeuces` reads a held deuce as a plain 2. */
function read(held: readonly number[], family: GameFamilyId, countDeuces = family !== "deuces_wild") {
  const cards = countDeuces ? held : held.filter(card => rank(card) !== "2");
  const ranks = cards.map(rank);
  const distinct = ranks.length > 0 && new Set(ranks).size === ranks.length;
  const straights = distinct ? STRAIGHTS.filter(straight => ranks.every(value => straight.includes(value))) : [];
  // "An Ace held with a 2, 3, 4 or 5 counts as low."
  const aceLow = ranks.includes("A") && ranks.some(value => "2345".includes(value));
  const places = ranks.map(value => value === "A" && aceLow ? -1 : RANKS.indexOf(value));
  const skipped = Math.max(...places) - Math.min(...places) + 1 - places.length;
  const count = (values: string) => ranks.filter(value => values.includes(value)).length;
  const oneSuit = cards.length > 0 && cards.every(card => suit(card) === suit(cards[0]));
  const completes = [...RANKS].filter(value => !ranks.includes(value) && straights.some(straight => straight.includes(value)));
  return { ranks, straights, skipped, count, completes, suit: oneSuit ? suit(cards[0]) : -1,
    /** What the line's own name says: "3 to a Straight Flush", "4 to a(n) … Straight (Flush)". */
    draw3: ranks.length === 3 && oneSuit && straights.length > 0, draw4: ranks.length === 4 && straights.length > 0,
    /** All of one suit and 10 or higher: the chart's royal draws. */
    royal: oneSuit && ranks.every(value => "TJQKA".includes(value)) };
}
type Reading = ReturnType<typeof read>;
const number = (name: string, words: RegExp) => Number(name.match(words)?.[1] ?? NaN);
const with2 = (hold: Reading) => hold.straights.filter(straight => straight.includes("2"));

/**
 * Every text, and what it says as a check. A type, "Open-Ended" or "Inside" is named exactly when it fits; the counts
 * and low-end terms are in some names only, and must fit wherever they are. Penalties need the discards: their checks
 * are in the penalty test.
 */
type Proof = { term: string; meaning: string; deuces?: string; example: string; fits?: (hold: Reading, name: string) => boolean; exact?: true };
const PROOFS: Record<ChartTermId, Proof> = {
  type_1: { term: "Type 1", exact: true,
    meaning: "Count the ranks your three cards skip between lowest and highest: no more than the number of Jacks, Queens and Kings you hold. Draws with an Ace, and 2-3-4, are type 2 instead; royal draws (all 10 or higher) are listed separately.",
    example: "5♥ 6♥ 7♥ skips no rank. 8♥ 9♥ J♥ skips one (the 10) and has one Jack.",
    fits: hold => hold.draw3 && hold.skipped <= hold.count("JQK") && !hold.count("A") && hold.ranks.join("") !== "234" && !hold.royal },
  type_2: { term: "Type 2", exact: true,
    meaning: "Your three cards skip one more rank between lowest and highest than they have Jacks, Queens and Kings. Any draw with an Ace, and 2-3-4, is type 2 as well; royal draws (all 10 or higher) are listed separately.",
    example: "5♥ 6♥ 8♥ skips one (the 7) and has no Jack, Queen or King. A♥ 3♥ 4♥ has an Ace.",
    fits: hold => hold.draw3 && (hold.skipped === hold.count("JQK") + 1 || hold.count("A") > 0 || hold.ranks.join("") === "234") && !hold.royal },
  type_3: { term: "Type 3", exact: true,
    meaning: "Your three cards skip two ranks between lowest and highest, and have no Jack, Queen, King or Ace.",
    example: "5♥ 7♥ 9♥ skips the 6 and the 8.",
    fits: hold => hold.draw3 && hold.skipped === 2 && !hold.count("JQKA") },
  // Four royal cards of one suit are "4 to a Royal Flush", a name with neither word.
  open_ended: { term: "Open-Ended", exact: true, meaning: "Four ranks in a row, with room for another at either end.",
    example: "5-6-7-8: a 4 or a 9 completes it.",
    fits: hold => hold.draw4 && !hold.royal && hold.skipped === 0 && hold.completes.length === 2 },
  inside: { term: "Inside", exact: true, meaning: "Only one rank completes it, because one is missing in the middle or there's an Ace at one end.",
    example: "5-6-8-9 needs a 7, and J-Q-K-A needs a 10.",
    fits: hold => hold.draw4 && !hold.royal && hold.completes.length === 1 && (hold.skipped === 1 || hold.count("A") === 1) },
  high_cards: { term: "High cards", meaning: "How many Jacks, Queens, Kings and Aces you hold: the cards that can make a high pair.",
    deuces: "How many Jacks, Queens, Kings and Aces you hold.",
    example: "10♥ J♥ Q♥ has 2 high cards.",
    fits: (hold, name) => number(name, /(\d) high cards?/) === hold.count("JQKA") },
  gaps: { term: "Gaps", meaning: "How many ranks are missing between the lowest and highest cards you hold. An Ace held with a 2, 3, 4 or 5 counts as low.",
    deuces: "How many ranks are missing between the lowest and highest cards you hold, leaving out deuces. An Ace held with a 3, 4 or 5 counts as low.",
    example: "5♥ 6♥ 8♥ has 1 gap (the 7).",
    fits: (hold, name) => number(name, /(\d) gaps?/) === hold.skipped },
  straight_patterns: { term: "Straight patterns", meaning: "How many different straights the cards you hold fit into.",
    deuces: "How many different straights the cards you hold fit into, leaving out deuces.",
    example: "5♥ 6♥ 7♥ has 3 straight patterns: 3-4-5-6-7, 4-5-6-7-8 and 5-6-7-8-9.",
    fits: (hold, name) => number(name, /(\d+) straight patterns?/) === hold.straights.length },
  low_end: { term: "Low-end draw",
    meaning: "Leaving out any deuces you hold, your cards fit a straight that has a 2 in it: A-2-3-4-5 or 2-3-4-5-6. Twos are wild, so only a deuce can fill that spot.",
    example: "4♥ 5♥ 6♥ fits 2-3-4-5-6.",
    fits: hold => with2(hold).length > 0 && with2(hold).every(straight => straight === "A2345" || straight === "23456") },
  // A held 2 is in every straight those cards make, so with a deuce counted as a 2 this could never fit.
  no_low_end: { term: "No low-end pattern", meaning: "Leaving out any deuces you hold, your cards don't fit any straight that has a 2 in it.",
    example: "6♥ 7♥ 8♥, with or without a deuce: the lowest straight they fit is 4-5-6-7-8.",
    fits: hold => hold.straights.length > 0 && !with2(hold).length },
  flush_penalty: { term: "Flush penalty",
    meaning: "You're throwing away a card in the same suit as all the cards you hold, so fewer are left to make the flush. If the line names only this penalty, there's no straight penalty.",
    deuces: "You're throwing away a card in the same suit as all the cards you hold (deuces aside), so fewer are left to make the flush. If the line names only this penalty, there's no straight penalty.",
    example: "Holding K♥ Q♥ and throwing away 7♥." },
  straight_penalty: { term: "Straight penalty",
    meaning: "You're throwing away a card that could have filled your straight, so fewer are left to make it. If the line names only this penalty, there's no flush penalty.",
    example: "Holding J♥ 10♥ and throwing away 8♣." },
  no_penalty: { term: "No penalty cards", meaning: "None of the cards you're throwing away could have helped the cards you keep make a straight or a flush.",
    example: "Holding K♥ Q♥ and throwing away 8♠ 5♣ 3♦." },
  penalty_cards: { term: "Penalty cards",
    meaning: "Cards you throw away that could have helped the ones you keep: one of their suit (a flush penalty), or a rank their straight needs (a straight penalty).",
    deuces: "Cards you throw away that could have helped the ones you keep: one of their suit, deuces aside (a flush penalty), or a rank their straight needs (a straight penalty).",
    example: "If you hold K♥ Q♥, a 7♥ is a flush penalty and a 9♣ is a straight penalty." },
};
/** A label's printed name and the terms explained for it, each worked out once. */
const labels = new Map<string, { name: string; ids: ReadonlySet<ChartTermId> }>();
function known(label: string, family: GameFamilyId) {
  const key = family + label;
  let value = labels.get(key);
  if (!value) labels.set(key, value = { name: describeLabel(label, family), ids: new Set(chartTerms([label], family).map(term => term.id)) });
  return value;
}
const shown = (label: string, family: GameFamilyId) => known(label, family).ids;
const nameOf = (label: string, family: GameFamilyId) => known(label, family).name;

/** Every hold of 1 to 4 cards. Its lowest card is a club: suits are interchangeable, so the rest are the same again. */
function* everyHold(): Generator<number[]> {
  for (let a = 0; a < 52; a += 4) {
    yield [a];
    for (let b = a + 1; b < 52; b++) {
      yield [a, b];
      for (let c = b + 1; c < 52; c++) {
        yield [a, b, c];
        for (let d = c + 1; d < 52; d++) yield [a, b, c, d];
      }
    }
  }
}
/** A hand with these held cards first, made up from the start of the deck (a hold's base name ignores the discards). */
const dealt = (held: readonly number[]) => {
  const hand = [...held];
  for (let card = 0; hand.length < 5; card++) if (!held.includes(card)) hand.push(card);
  return hand as unknown as Hand;
};

/** Every term of a family, from labels that use them all. */
const all = (family: GameFamilyId): ChartTerm[] => chartTerms(family === "deuces_wild"
  ? ["D0_3SF_g1_w2_d0|pen:none", "D0_3SF_g1_w2_d1|pen:flush,straight", "D0_2SF_g0_h0_w4_d0"]
  : ["3SF_t1", "3SF_t2", "3SF_t3", "4ST_open_h0", "4SF_inside", "3ST_g0_h2_w3|pen:none", "2RF_JT|pen:flush,straight"], family);

describe("the meanings of a chart's terms", () => {
  it.each(families)("%s: every text is the one checked here", family => {
    const shownTerms = [...all(family), ...chartTerms([], family, { tieBreak: true })];
    expect(shownTerms.length).toBe(family === "deuces_wild" ? 9 : 12);
    for (const { id, ...text } of shownTerms) {
      const { term, meaning, deuces, example } = PROOFS[id];
      expect(text).toEqual({ term, meaning: family === "deuces_wild" ? deuces ?? meaning : meaning, example });
    }
  });

  it.each(families)("%s: every hold of 1 to 4 cards fits the words its name uses, and no other", family => {
    const wrong: string[] = [], used = new Set<ChartTermId>(), deucesMatter = new Set<ChartTermId>();
    for (const held of everyHold()) {
      const { base } = describeHoldUnchecked(dealt(held), (1 << held.length) - 1, family);
      const ids = shown(base, family), name = nameOf(base, family);
      if (!ids.size && (family === "deuces_wild" || held.length < 3)) continue;
      const hold = read(held, family), plain = family === "deuces_wild" && held.some(card => rank(card) === "2") ? read(held, family, true) : null;
      for (const [id, { fits, exact }] of Object.entries(PROOFS) as [ChartTermId, Proof][]) {
        if (!fits || !(ids.has(id) || exact && family !== "deuces_wild")) continue;
        if (fits(hold, name) !== ids.has(id) && wrong.length < 10) wrong.push(`${held.map(formatCard).join(" ")}: ${id} (${name})`);
        if (ids.has(id)) used.add(id);
        if (ids.has(id) && plain && !fits(plain, name)) deucesMatter.add(id);
      }
      if (ids.has("low_end") && ids.has("no_low_end")) wrong.push(`${name}: both low-end terms`);
    }
    expect(wrong).toEqual([]);
    expect([...used].sort()).toEqual((family === "deuces_wild" ? ["gaps", "high_cards", "low_end", "no_low_end", "straight_patterns"]
      : ["gaps", "high_cards", "inside", "open_ended", "straight_patterns", "type_1", "type_2", "type_3"]));
    // Where a held deuce would change the answer, the words must say to leave it out: 2c 6h 7h 8h has a 2, and "no low-end".
    if (family === "deuces_wild") {
      for (const { id, meaning } of all(family)) if (PROOFS[id].fits) expect(/leaving out (?:any )?deuces/i.test(meaning), `${id}: ${meaning}`).toBe(deucesMatter.has(id));
      expect([...deucesMatter].sort()).toEqual(["gaps", "low_end", "no_low_end", "straight_patterns"]);
    }
  }, 60_000);

  // One deal in every 5, to keep the run short (it also passes on every deal, in 45 seconds). In Deuces Wild, holds that
  // discard a deuce are left out: a chart always holds its deuces, and the engine doesn't count one as a flush penalty.
  it.each(["jacks_or_better", "deuces_wild"] as const)("%s: a penalty is named exactly when a discard fits its words", family => {
    const wrong: string[] = [];
    let named = 0, deucesMatter = false;
    const holds = new Map<number, Reading>(); // read once for each set of held cards
    const words = (held: readonly number[]) => {
      const key = held.reduce((sum, card) => sum * 53 + card + 1, 0);
      let hold = holds.get(key);
      if (!hold) holds.set(key, hold = read(held, family));
      return hold;
    };
    const deals = getCanonicalHands();
    for (let deal = 0; deal < deals.length; deal += 5) for (let mask = 0; mask < 32; mask++) {
      const { hand } = deals[deal];
      const held = hand.filter((_, index) => mask & (1 << index)), discards = hand.filter((_, index) => !(mask & (1 << index)));
      if (family === "deuces_wild" && discards.some(card => rank(card) === "2")) continue;
      const hold = words(held), pattern = describeHoldUnchecked(hand, mask, family), label = refinementKey(pattern, 2), ids = shown(label, family);
      const ofSuit = discards.filter(card => suit(card) === hold.suit).length, ofStraight = discards.filter(card => hold.completes.includes(rank(card))).length;
      if (ofSuit || ofStraight) named++;
      if (ofSuit && held.some(card => suit(card) !== hold.suit)) deucesMatter = true;
      if (ids.has("flush_penalty") !== ofSuit > 0 || ids.has("straight_penalty") !== ofStraight > 0 || ids.has("no_penalty") !== (!ofSuit && !ofStraight) ||
          // "Penalty cards": the tie-break counts each kind.
          pattern.flushPenalty !== ofSuit || pattern.straightPenalty !== ofStraight) {
        if (wrong.length < 10) wrong.push(`${hand.map(formatCard).join(" ")}, held ${held.map(formatCard).join(" ")}: ${label}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(named).toBeGreaterThan(100_000);
    for (const { id, meaning } of [...all(family), ...chartTerms([], family, { tieBreak: true })])
      if (id === "flush_penalty" || id === "penalty_cards") expect(meaning.includes("deuces aside"), meaning).toBe(deucesMatter);
  }, 120_000);

  const cards = (text: string) => text.replace(/10/g, "T").replace(/♥/g, "h").replace(/♣/g, "c").replace(/♠/g, "s").replace(/♦/g, "d");
  /** The groups of cards an example shows, e.g. "K♥ Q♥" and "7♥". */
  const groups = (example: string) => [...cards(example).matchAll(/[2-9TJQKA][hcsd]\b(?: [2-9TJQKA][hcsd]\b)*/g)].map(match => match[0]);

  it.each(families)("%s: each example is a hold whose name uses the term, with the numbers the example gives", family => {
    for (const { id, term, example } of [...all(family), ...chartTerms([], family, { tieBreak: true })]) {
      const [first, ...rest] = groups(example);
      if (id === "flush_penalty" || id === "straight_penalty" || id === "no_penalty") {
        // Held cards, then the ones thrown away; the rest of the hand is made up with cards that aren't penalties.
        const spare = ["8s", "5c", "3d", "4c"].filter(card => !rest[0].includes(card[0])), held = first.split(" ");
        const hand = parseHand([...held, ...rest[0].split(" "), ...spare].slice(0, 5).join(" "));
        const label = describeHoldUnchecked(hand, (1 << held.length) - 1, family);
        expect(chartTerms([refinementKey(label, 2)], family).map(item => item.term), example).toEqual([term]);
        continue;
      }
      if (id === "penalty_cards") {
        expect([first, ...rest]).toEqual(["Kh Qh", "7h", "9c"]);
        expect(describeHoldUnchecked(parseHand("Kh Qh 7h 3d 4c"), 3, family)).toMatchObject({ flushPenalty: 1, straightPenalty: 0 });
        expect(describeHoldUnchecked(parseHand("Kh Qh 9c 3d 4c"), 3, family)).toMatchObject({ flushPenalty: 0, straightPenalty: 1 });
        continue;
      }
      if (id === "open_ended" || id === "inside") {
        const runs = [...cards(example).matchAll(/([2-9TJQKA](?:-[2-9TJQKA]){3})\D* (?:a|needs a) ([2-9T])(?: or a ([2-9T]))?/g)];
        expect(runs.length).toBe(id === "inside" ? 2 : 1);
        for (const [, run, ...completes] of runs) {
          const ranks = run.split("-");
          const label = describeHoldUnchecked(dealt(ranks.map((value, index) => parseCard(value + "hcsd"[index]))), 15, family).base;
          expect(chartTerms([label], family).map(item => item.id), run).toContain(id);
          expect([...RANKS].filter(value => !ranks.includes(value) && STRAIGHTS.some(straight => [...ranks, value].every(item => straight.includes(item))))).toEqual(completes.filter(Boolean));
        }
        continue;
      }
      expect(first, example).toBeDefined();
      for (const group of [first, ...rest]) {
        const held = group.split(" ").map(parseCard), name = nameOf(describeHoldUnchecked(dealt(held), (1 << held.length) - 1, family).base, family);
        const { skipped, count, straights } = read(held, family);
        if (id.startsWith("type_")) {
          expect(name, group).toContain(`(${term.toLowerCase()})`);
          // "skips no rank", "skips one (the 10)", "skips the 6 and the 8".
          const says = cards(example).match(new RegExp(`${group} skips ([^.]*?)(?: and has|\\.)`));
          if (says) expect(says[1].match(/\bthe [2-9T]\b/g)?.length ?? 0, group).toBe(skipped);
        } else if (id === "high_cards") expect(example).toContain(`has ${count("JQKA")} high cards`);
        else if (id === "gaps") expect(example).toContain(`has ${skipped} gap (`);
        else if (id === "straight_patterns") expect([...example.matchAll(/\d(?:-\d){4}/g)].map(match => match[0].replace(/-/g, ""))).toEqual(straights);
        else expect(chartTerms(["D0_" + `3SF_g${skipped}_w${straights.length}_d${id === "low_end" ? 1 : 0}`], family).map(item => item.id), name).toContain(id);
        if (id === "low_end" || id === "no_low_end") {
          expect(shown(describeHoldUnchecked(dealt(held), 7, family).base, family).has(id)).toBe(true);
          if (/with or without a deuce/.test(example)) expect(shown(describeHoldUnchecked(dealt([parseCard("2c"), ...held]), 15, family).base, family).has(id)).toBe(true);
          expect(straights[0]).toBe(example.match(/\d(?:-\d){4}/)![0].replace(/-/g, "")); // its lowest straight
        }
      }
    }
  });

  it("explains only the terms the labels use, in one order, and nothing when they use none", () => {
    const ids = (labels: string[], family: GameFamilyId = "jacks_or_better") => chartTerms(labels, family).map(term => term.id);
    expect(ids(["RF", "4RF", "HP", "LP", "4FL", "KQJ_unsuited", "2RF_QJ", "1H_A", "DRAW5"])).toEqual([]);
    expect(ids([])).toEqual([]);
    expect(ids(["3SF_t2"])).toEqual(["type_2"]);
    expect(ids(["2RF_JT|pen:none", "3SF_t3", "3SF_t1"])).toEqual(["type_1", "type_3", "no_penalty"]);
    expect(ids(["RF / 4SF_open / 4ST_inside_h3"])).toEqual(["open_ended", "inside", "high_cards"]); // a grouped line
    expect(ids(["2RF_JT|pen:flush"])).toEqual(["flush_penalty"]);
    expect(ids(["2RF_JT|pen:flush,straight"])).toEqual(["flush_penalty", "straight_penalty"]);
    expect(ids(["D1_3RF_w1_d0|pen:none"], "deuces_wild")).toEqual(["straight_patterns", "no_low_end", "no_penalty"]);
    // The Reference strategy counts its penalties.
    expect(ids(["2RF_JT|pen:none|p:0,0"])).toEqual(["no_penalty"]);
    expect(ids(["2RF_JT|pen:flush,straight|p:1,2"])).toEqual(["flush_penalty", "straight_penalty"]);
    expect(ids(["2RF_JT|pen:straight|p:0,1"])).toEqual(["straight_penalty"]);
    // With the tie-break rule printed too: "Penalty cards", unless a line's own term explains them.
    expect(CHART_TIE_RULE).toMatch(/penalty cards.*flush penalties.*straight penalties/);
    const tieBreak = (labels: string[]) => chartTerms(labels, "jacks_or_better", { tieBreak: true }).map(term => term.id);
    expect(tieBreak(["RF", "3SF_t2"])).toEqual(["type_2", "penalty_cards"]);
    expect(tieBreak(["3SF_t2|pen:none"])).toEqual(["type_2", "no_penalty"]);
    expect(tieBreak(["2RF_JT|pen:straight"])).toEqual(["straight_penalty"]);
    expect(() => chartTerms(["MAGIC"], "jacks_or_better")).toThrow(/Unknown/);
  });

  it("says nothing about deuces outside Deuces Wild, and keeps each meaning to two sentences", () => {
    for (const family of families) for (const { meaning, example } of [...all(family), ...chartTerms([], family, { tieBreak: true })]) {
      expect(meaning.match(/\.(?: |$)/g)!.length, meaning).toBeLessThanOrEqual(2);
      // "With or without a deuce" is in a term only Deuces Wild uses.
      if (family !== "deuces_wild") expect(meaning + example).not.toMatch(/deuce|wild/i);
    }
  });
});
