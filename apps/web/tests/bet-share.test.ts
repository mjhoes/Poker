import { describe, expect, it } from "vitest";
import { analyzeHandFast, computeStatistics, parseHand, standardVariant } from "@perfect-draw/engine";
import { getLibraryPayTable, PAY_TABLE_LIBRARY } from "@perfect-draw/paytables";
import { betShare, comparedUnit, rankedShares } from "../src/components/ui/BetShare";
import { dollarsFor } from "../src/components/ui/CoinAmount";

describe("costs and hold values are a share of the bet", () => {
  const table = getLibraryPayTable(PAY_TABLE_LIBRARY.find(item => item.name === "8/5 Jacks or Better")!.id);
  const evOf = (hand: string, coins: number) => {
    const { results } = analyzeHandFast(parseHand(hand), standardVariant.valueVector(table, coins, {}), table.familyId);
    return (mask: number) => results.find(row => row.mask === mask)!.ev;
  };
  it("reads the checked figures on 8/5 Jacks or Better at 5 coins", () => {
    const pair = evOf("7c 7d Ks 4h 2c", 5), cost = pair(0b00011) - pair(0b00111);
    expect(cost).toBeCloseTo(0.733, 3);
    expect(betShare(cost, 5, { long: true })).toBe("14.7% of your bet");
    expect(dollarsFor(cost, 100)).toBe("$0.73");
    expect(betShare(pair(0b00011), 5)).toBe("81.4%");
    const royal = evOf("Kh Qh Jh Th 9c", 5)(0b01111);
    expect(royal).toBeCloseTo(97.234, 3);
    expect(betShare(royal, 5, { long: true })).toBe("19.4\u00a0× your bet");
    expect(betShare(royal, 5)).toBe("19.4×");
  });
  it("is the same at 1 and 5 coins when the pays scale, and follows the pays when they don't (the royal)", () => {
    const one = evOf("7c 7d Ks 4h 2c", 1), five = evOf("7c 7d Ks 4h 2c", 5);
    expect(betShare(one(0b00011) - one(0b00111), 1)).toBe("14.7%");
    expect(betShare(five(0b00011) - five(0b00111), 5)).toBe("14.7%");
    // A royal pays 250 for one coin and 4,000 for five.
    expect(betShare(evOf("Kh Qh Jh Th 9c", 1)(0b01111), 1)).toBe("774.5%");
  });
  it("shows an exact zero as 0%, and never a real cost as 0%", () => {
    expect(betShare(0, 5)).toBe("0%");
    expect(betShare(-0, 5, { signed: true })).toBe("0%");
    expect(betShare(3e-16, 5, { signed: true })).toBe("0%"); // two equal holds, less rounding noise
    expect(betShare(0.0004, 5)).toBe("<0.1%");
    expect(betShare(-0.0004, 5)).toBe("−<0.1%");
    expect(betShare(0.0004, 5, { digits: 2, signed: true })).toBe("+0.01%");
    expect(betShare(0.0001, 5, { digits: 2, long: true })).toBe("<0.01% of your bet");
    expect(betShare(0.0025, 5)).toBe("0.1%"); // 0.05% rounds up to what one decimal can show
  });
  it("keeps signs, and turns into bets at 1,000% as shown", () => {
    expect(betShare(-0.7327, 5)).toBe("−14.7%");
    expect(betShare(0.7327, 5, { signed: true })).toBe("+14.7%");
    expect(betShare(49.99, 5)).toBe("999.8%");
    expect(betShare(49.999, 5)).toBe("10×"); // never "1000.0%"
    expect(betShare(-50, 5, { long: true })).toBe("−10\u00a0× your bet");
    expect(betShare(4000, 5)).toBe("800×");
    expect(betShare(20000, 5)).toBe("4,000×");
  });
  it("keeps costs spread over every hand readable", () => {
    const fine = (percent: number) => betShare(percent, 100, { digits: "fine" });
    expect([12.34, 1.234, 0.5, 0.0123, 0.00123, 0.00001].map(fine)).toEqual(["12.3%", "1.2%", "0.50%", "0.012%", "0.0012%", "<0.0001%"]);
  });
  it("gives a ranked list a second decimal only when different holds would read the same", () => {
    expect(rankedShares([4.07, 3.33, 3.33, 2.38], 5)).toEqual({ inBets: false, digits: 1 });
    expect(rankedShares([4.07, 1.802, 1.8, 1.8], 5)).toEqual({ inBets: false, digits: 2 }); // 36.04% and 36.00%
  });
  it("gives a list or a comparison one unit: all in bets when the best is 1,000% or more", () => {
    const evs = [4000, 12.555, 12.55, 2.35, 0.0001], format = rankedShares(evs, 5);
    expect(evs.map(ev => betShare(ev, 5, format))).toEqual(["800.000×", "2.511×", "2.510×", "0.470×", "<0.001×"]);
    expect(betShare(12.555 - 4000, 5, format)).toBe("−797.489×");
    const plain = rankedShares([4000, 12.555, 2.35], 5);
    expect([4000, 12.555, 2.35].map(ev => betShare(ev, 5, plain))).toEqual(["800.0×", "2.5×", "0.5×"]);
    // Up to 999.9% as shown it stays a percentage.
    expect(rankedShares([49.99, 5], 5).inBets).toBe(false);
    expect(rankedShares([49.999, 5], 5).inBets).toBe(true);
    const parts = comparedUnit([97.234, 12.555], 5);
    expect([97.234, 0.5, 0.0004, 0].map(ev => betShare(ev, 5, { ...parts, signed: true }))).toEqual(["+19.45×", "+0.10×", "+<0.01×", "0×"]);
    expect(comparedUnit([4.068, 3.335], 5)).toEqual({});
  });
});

describe("the cost of mistakes on Statistics", () => {
  it("is what the optimal return falls by, at any bet", () => {
    for (const coins of [1, 3, 5]) {
      const at = Date.UTC(2026, 10, 27, 15);
      const report = computeStatistics([0, 0.4 * coins, 0, 0.02 * coins].map((evLoss, index) => ({ bestLabel: "LP", chosenLabel: evLoss ? "HP" : "LP", evLoss, createdAt: at + index })),
        { familyId: "jacks_or_better", coins, optimalReturnPct: 97.298, frequencies: { LP: 1 } }, at + 10, { timeZone: "UTC" });
      expect(betShare(report.evLostPer1000! / 1000, coins, { digits: 3 })).toBe("10.500%");
      expect(report.optimalReturnPct - report.trend[0].evLostPer1000 / (10 * coins)).toBeCloseTo(report.trend[0].asDrilledReturnPct, 10);
      // Each pair's part of it adds up to it.
      expect(report.confusion.reduce((sum, row) => sum + row.evLostTotal / report.n, 0)).toBeCloseTo(report.evLostPer1000! / 1000, 10);
    }
  });
});
