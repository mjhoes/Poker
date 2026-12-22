import { describe, expect, it } from "vitest";
import { heldName, pairNames, shortHoldName } from "../src/table/hold-names";
import { ordinal, rankHolds } from "../src/table/HoldOptions";

describe("short hold names", () => {
  it("keep the hold and drop the chart's refinements", () => {
    expect(shortHoldName("2RF_KJ|pen:straight", "jacks_or_better")).toBe("2 to a Royal (K–J)");
    expect(shortHoldName("2RF_JT|pen:flush,straight", "jacks_or_better")).toBe("2 to a Royal (J–10)");
    expect(shortHoldName("KQJ_unsuited|pen:straight", "jacks_or_better")).toBe("Unsuited KQJ");
    expect(shortHoldName("4ST_inside_h3", "jacks_or_better")).toBe("4 to an Inside Straight");
    expect(shortHoldName("1H_J|pen:flush,straight", "jacks_or_better")).toBe("Single Jack");
    expect(shortHoldName("3FL_h1", "jacks_or_better")).toBe("3 to a Flush");
    expect(shortHoldName("OTHER_2|pen:flush", "jacks_or_better")).toBe("Other 2 cards");
    expect(shortHoldName("HP", "jacks_or_better")).toBe("High pair");
    expect(shortHoldName("3ST_g1_h1_w2", "jacks_or_better")).toBe("3 to a Straight");
  });
  it("name a grouped label by its first part and leave unknown labels alone", () => {
    expect(shortHoldName("4FL / 2RF_QJ", "jacks_or_better")).toBe("4 to a Flush");
    expect(shortHoldName("NOT_A_LABEL", "jacks_or_better")).toBe("NOT_A_LABEL");
  });
});

describe("names from the cards held", () => {
  it("say which extra cards a hold keeps, in a natural and a wild game", () => {
    const named = (label: string, masks: number[], family = "jacks_or_better") => masks.map(mask => heldName(label, mask, family, shortHoldName));
    expect(named("LP", [0b00011, 0b00111, 0b01111])).toEqual(["Low pair", "Low pair + kicker", "Low pair + two cards"]);
    expect(named("HP", [0b11000, 0b11111])).toEqual(["High pair", "High pair + three cards"]);
    expect(named("3K", [0b00111, 0b01111, 0b11111])).toEqual(["Three of a kind", "Three of a kind + kicker", "Three of a kind + two cards"]);
    expect(named("2P", [0b01111, 0b11111])).toEqual(["Two pair", "Two pair + fifth card"]);
    expect(named("4FL|pen:straight", [0b01111])).toEqual(["4 to a Flush"]);
    expect(named("HIGH_CARD", [0b11111])).toEqual(["All five cards"]); // a low pair and the other three
    expect(heldName("D1_3K", 0b01111, "deuces_wild")).toBe("Three of a kind (one deuce held) + kicker");
    expect(heldName("D0_LP", 0b00111, "deuces_wild")).toBe("Pair of 3s through Tens (no deuces held) + kicker");
    // Where the kicker belongs in the hold, the engine's own name says so.
    expect(heldName("4K_A_w234", 0b11111, "double_double_bonus")).toBe("Four Aces with a 2, 3, or 4 kicker");
    expect(heldName("4K_A", 0b01111, "double_double_bonus")).toBe("Four Aces");
  });
  it("tell a pair's two holds apart, either way round, and never claim more than is known", () => {
    const names = (extras?: [number, number][], bestLabel = "LP", chosenLabel = "LP") => Object.values(pairNames({ bestLabel, chosenLabel, extras }, "jacks_or_better", shortHoldName));
    expect(names([[0, 1]])).toEqual(["Low pair", "Low pair + kicker"]);
    expect(names([[1, 0]])).toEqual(["Low pair + kicker", "Low pair"]);
    expect(names([[0, 1], [0, 2]])).toEqual(["Low pair", "Low pair + extra cards"]);
    expect(names([[0, 1], [1, 0]])).toEqual(["Low pair", "Low pair (different cards)"]);
    expect(names([[0, 0]])).toEqual(["Low pair", "Low pair (different cards)"]);
    expect(names(undefined)).toEqual(["Low pair", "Low pair (different cards)"]); // saved with labels only
    expect(names([[0, 1]], "4FL")).toEqual(["4 to a Flush", "Low pair + kicker"]);
    expect(names([[0, 0], [0, 1]], "4FL")).toEqual(["4 to a Flush", "Low pair"]);
    expect(names(undefined, "4FL")).toEqual(["4 to a Flush", "Low pair"]);
  });
});

describe("hold places", () => {
  it("ranks holds best first and lets equal holds share a place", () => {
    const ranked = rankHolds([{ mask: 1, label: "a", ev: 1 }, { mask: 2, label: "b", ev: 3 }, { mask: 3, label: "c", ev: 3 }, { mask: 4, label: "d", ev: 2 }]);
    expect(ranked.map(row => [row.mask, row.rank])).toEqual([[2, 1], [3, 1], [4, 3], [1, 4]]);
  });
  it("writes English ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 32].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "32nd"]);
  });
});
