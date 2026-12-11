import { describe, expect, it } from "vitest";
import { shortHoldName } from "../src/table/hold-names";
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

describe("hold places", () => {
  it("ranks holds best first and lets equal holds share a place", () => {
    const ranked = rankHolds([{ mask: 1, label: "a", ev: 1 }, { mask: 2, label: "b", ev: 3 }, { mask: 3, label: "c", ev: 3 }, { mask: 4, label: "d", ev: 2 }]);
    expect(ranked.map(row => [row.mask, row.rank])).toEqual([[2, 1], [3, 1], [4, 3], [1, 4]]);
  });
  it("writes English ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 32].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "32nd"]);
  });
});
