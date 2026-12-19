import { describe, expect, it } from "vitest";
import { phoneSessionMeta } from "../src/table/session-title";

describe("phone session header", () => {
  it("adds nothing when the default name already says the pay table and coin", () => {
    expect(phoneSessionMeta("8/5 Jacks or Better · $1", { paytable: "8/5 Jacks or Better", denomination: "$1" })).toBe("");
  });
  it("names the pay table and coin a custom name leaves out", () => {
    expect(phoneSessionMeta("Bellagio bar top", { paytable: "9/6 Jacks or Better", denomination: "25¢" })).toBe("9/6 Jacks or Better · 25¢");
    expect(phoneSessionMeta("Bellagio 25¢", { paytable: "9/6 Jacks or Better", denomination: "25¢" })).toBe("9/6 Jacks or Better");
  });
  it("always says when this hand is on another pay table", () => {
    expect(phoneSessionMeta("9/6 Jacks or Better · 25¢", { paytable: "9/6 Jacks or Better", denomination: "25¢", switchedPaytable: "8/5 Jacks or Better" }))
      .toBe("8/5 Jacks or Better (this hand)");
  });
});

describe("phone session header, coin values", () => {
  it("doesn't mistake $10 or $1.50 for $1", () => {
    expect(phoneSessionMeta("Jacks or Better · $10", { paytable: "Jacks or Better", denomination: "$1" })).toBe("$1");
    expect(phoneSessionMeta("Jacks or Better · $1.50", { paytable: "Jacks or Better", denomination: "$1" })).toBe("$1");
  });
});
