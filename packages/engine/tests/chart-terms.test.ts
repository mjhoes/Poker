import { describe, expect, it } from "vitest";
import { chartTerms, describeLabel, formatCard, GAME_FAMILIES, getCanonicalHands, parseCard, parseHand, refinementKey } from "../src";
import { describeHoldUnchecked } from "../src/labels";
import type { ChartTerm, ChartTermId, GameFamilyId, Hand } from "../src";

/*
 * The meanings players read (src/chart-terms.ts), each written out again here as a check on the cards alone and compared
 * with the name the engine gives every hold. The checks work on ranks as people read them (a list of the ten straights,
 * not the engine's bit masks), so a meaning and the code can't drift apart unnoticed.
 */
const RANKS = "23456789TJQKA";
const STRAIGHTS = ["A2345", "23456", "34567", "45678", "56789", "6789T", "789TJ", "89TJQ", "9TJQK", "TJQKA"];
const families = Object.keys(GAME_FAMILIES) as GameFamilyId[];
const rank = (card: number) => RANKS[card >> 2];
const suit = (card: number) => card & 3;
const isHigh = (value: string) => "JQKA".includes(value);

/** What the meanings talk about, worked out from the held cards ("leaving out deuces" in Deuces Wild). */
function read(held: readonly number[], family: GameFamilyId) {
  const cards = family === "deuces_wild" ? held.filter(card => rank(card) !== "2") : held;
  const ranks = cards.map(rank);
  const distinct = ranks.length > 0 && new Set(ranks).size === ranks.length;
  const straights = distinct ? STRAIGHTS.filter(straight => ranks.every(value => straight.includes(value))) : [];
  // "An Ace held with a 2, 3, 4 or 5 counts as low."
  const aceLow = ranks.includes("A") && ranks.some(value => "2345".includes(value));
  const places = ranks.map(value => value === "A" && aceLow ? -1 : RANKS.indexOf(value));
  const missing = Math.max(...places) - Math.min(...places) + 1 - places.length;
  return { ranks, straights, missing, high: ranks.filter(isHigh).length, oneSuit: cards.length > 0 && cards.every(card => suit(card) === suit(cards[0])) };
}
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
const number = (name: string, words: RegExp) => { const match = name.match(words); return match ? Number(match[1]) : null; };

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

describe("the meanings of a chart's terms", () => {
  it.each(families)("%s: every hold of 1 to 4 cards fits the words its name uses, and no other", family => {
    const wrong: string[] = [], used = new Set<ChartTermId>();
    const check = (ok: boolean, held: readonly number[], what: string) => { if (!ok && wrong.length < 10) wrong.push(`${held.map(formatCard).join(" ")}: ${what}`); };
    for (const held of everyHold()) {
      const { base } = describeHoldUnchecked(dealt(held), (1 << held.length) - 1, family);
      const ids = shown(base, family), name = nameOf(base, family);
      if (!ids.size) { if (family === "deuces_wild" || held.length < 3) continue; }
      for (const id of ids) used.add(id);
      const { ranks, straights, missing, high, oneSuit } = read(held, family);
      const royal = oneSuit && ranks.every(value => "TJQKA".includes(value));
      if (family !== "deuces_wild") {
        // Types: exactly the 3-card straight flush draws that aren't royal draws, and exactly one type each.
        const hasAce = ranks.includes("A"), is234 = ranks.join("") === "234";
        const draw3 = held.length === 3 && oneSuit && straights.length > 0 && !royal, special = hasAce || is234;
        check(ids.has("type_1") === (draw3 && high >= missing && !special), held, `type 1 (${name})`);
        check(ids.has("type_2") === (draw3 && (high === missing - 1 || special)), held, `type 2 (${name})`);
        check(ids.has("type_3") === (draw3 && missing === 2 && high === 0), held, `type 3 (${name})`);
        // Open-ended and inside: the 4-card straight and straight flush draws, by the ranks that complete them.
        const draw4 = held.length === 4 && straights.length > 0 && !royal;
        const inRow = missing === 0, room = !ranks.includes("A");
        check(ids.has("open_ended") === (draw4 && inRow && room), held, `open-ended (${name})`);
        check(ids.has("inside") === (draw4 && (!inRow || !room)), held, `inside (${name})`);
        if (draw4) {
          const completes = [...RANKS].filter(value => !ranks.includes(value) && STRAIGHTS.some(straight => [...ranks, value].every(item => straight.includes(item))));
          check(completes.length === (ids.has("open_ended") ? 2 : 1), held, `completed by ${completes.join(", ")} (${name})`);
        }
      }
      // The numbers in a name count what the words say they count.
      if (ids.has("high_cards")) check(number(name, /(\d) high cards?/) === high, held, name);
      if (ids.has("gaps")) check(number(name, /(\d) gaps?/) === missing, held, name);
      if (ids.has("straight_patterns")) check(number(name, /(\d+) straight patterns?/) === straights.length, held, name);
      if (ids.has("low_end") || ids.has("no_low_end")) {
        check(ids.has("low_end") === straights.some(straight => straight.includes("2")), held, name);
        check(ids.has("low_end") !== ids.has("no_low_end"), held, name);
        check(straights.filter(straight => straight.includes("2")).every(straight => straight === "A2345" || straight === "23456"), held, name);
      }
    }
    expect(wrong).toEqual([]);
    expect([...used].sort()).toEqual((family === "deuces_wild" ? ["gaps", "high_cards", "low_end", "no_low_end", "straight_patterns"]
      : ["gaps", "high_cards", "inside", "open_ended", "straight_patterns", "type_1", "type_2", "type_3"]));
  }, 60_000);

  // One deal in every 5, to keep the run short (it also passes on every deal, in 45 seconds). In Deuces Wild, holds that
  // discard a deuce are left out: a chart always holds its deuces, and the engine doesn't count one as a flush penalty.
  it.each(["jacks_or_better", "deuces_wild"] as const)("%s: a penalty is named exactly when a discard fits its words", family => {
    const wrong: string[] = [];
    let named = 0;
    // What the words say of a hold, worked out once for each set of held cards.
    const holds = new Map<number, { suit: number; completes: string }>();
    const words = (held: readonly number[]) => {
      const key = held.reduce((sum, card) => sum * 53 + card + 1, 0);
      let hold = holds.get(key);
      if (!hold) {
        const { ranks, straights, oneSuit } = read(held, family);
        hold = { suit: oneSuit ? suit(held.find(card => family !== "deuces_wild" || rank(card) !== "2")!) : -1,
          completes: [...RANKS].filter(value => !ranks.includes(value) && straights.some(item => item.includes(value))).join("") };
        holds.set(key, hold);
      }
      return hold;
    };
    const deals = getCanonicalHands();
    for (let deal = 0; deal < deals.length; deal += 5) for (let mask = 0; mask < 32; mask++) {
      const { hand } = deals[deal];
      const held = hand.filter((_, index) => mask & (1 << index)), discards = hand.filter((_, index) => !(mask & (1 << index)));
      if (family === "deuces_wild" && discards.some(card => rank(card) === "2")) continue;
      const hold = words(held), label = refinementKey(describeHoldUnchecked(hand, mask, family), 2), ids = shown(label, family);
      const flush = discards.some(card => suit(card) === hold.suit), straight = discards.some(card => hold.completes.includes(rank(card)));
      if (flush || straight) named++;
      if (ids.has("flush_penalty") !== flush || ids.has("straight_penalty") !== straight || ids.has("no_penalty") !== (!flush && !straight)) {
        if (wrong.length < 10) wrong.push(`${hand.map(formatCard).join(" ")}, held ${held.map(formatCard).join(" ")}: ${label}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(named).toBeGreaterThan(100_000);
  }, 120_000);

  /** Every term of a family, from labels that use them all. */
  const all = (family: GameFamilyId): ChartTerm[] => chartTerms(family === "deuces_wild"
    ? ["D0_3SF_g1_w2_d0|pen:none", "D0_3SF_g1_w2_d1|pen:flush,straight", "D0_2SF_g0_h0_w4_d0"]
    : ["3SF_t1", "3SF_t2", "3SF_t3", "4ST_open_h0", "4SF_inside", "3ST_g0_h2_w3|pen:none", "2RF_JT|pen:flush,straight"], family);
  const cards = (text: string) => text.replace(/10/g, "T").replace(/♥/g, "h").replace(/♣/g, "c").replace(/♠/g, "s").replace(/♦/g, "d");
  /** The groups of cards an example shows, e.g. "K♥ Q♥" and "7♥". */
  const groups = (example: string) => [...cards(example).matchAll(/[2-9TJQKA][hcsd](?: [2-9TJQKA][hcsd])*/g)].map(match => match[0]);

  it.each(families)("%s: each example is a hold whose name uses the term, with the numbers the example gives", family => {
    for (const { id, term, example } of all(family)) {
      const [first, ...rest] = groups(example);
      if (id === "flush_penalty" || id === "straight_penalty" || id === "no_penalty") {
        // Held cards, then the ones thrown away; the rest of the hand is made up with cards that aren't penalties.
        const spare = ["8s", "5c", "3d", "4c"].filter(card => !rest[0].includes(card[0])), held = first.split(" ");
        const hand = parseHand([...held, ...rest[0].split(" "), ...spare].slice(0, 5).join(" "));
        const label = describeHoldUnchecked(hand, (1 << held.length) - 1, family);
        expect(chartTerms([refinementKey(label, 2)], family).map(item => item.term), example).toEqual([term]);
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
        const { missing, high, straights } = read(held, family);
        if (id.startsWith("type_")) expect(name, group).toContain(`(${term.toLowerCase()})`);
        else if (id === "high_cards") expect(example).toContain(`has ${high} high cards`);
        else if (id === "gaps") expect(example).toContain(`has ${missing} gap (`);
        else if (id === "straight_patterns") expect([...example.matchAll(/\d(?:-\d){4}/g)].map(match => match[0].replace(/-/g, ""))).toEqual(straights);
        else expect(chartTerms(["D0_" + `3SF_g${missing}_w${straights.length}_d${id === "low_end" ? 1 : 0}`], family).map(item => item.id), name).toContain(id);
        if (id === "low_end" || id === "no_low_end") {
          expect(shown(describeHoldUnchecked(dealt(held), 7, family).base, family).has(id)).toBe(true);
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
    expect(() => chartTerms(["MAGIC"], "jacks_or_better")).toThrow(/Unknown/);
  });

  it("says nothing about deuces outside Deuces Wild, and keeps each meaning to two sentences", () => {
    for (const family of families) {
      const terms = all(family);
      expect(terms.length).toBe(family === "deuces_wild" ? 8 : 11);
      for (const { meaning, example } of terms) {
        expect(meaning.match(/\.(?: |$)/g)!.length, meaning).toBeLessThanOrEqual(2);
        if (family !== "deuces_wild") expect(meaning + example).not.toMatch(/deuce|wild/i);
      }
    }
  });
});
