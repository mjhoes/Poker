import { describe, expect, it } from "vitest";
import { buildLabel } from "../src/components/BuildStamp";

describe("build stamp", () => {
  it("names the commit and the build time", () => {
    const label = buildLabel("623766f", "2026-12-19T18:04:00Z", "en-US");
    expect(label).toMatch(/^BUILD 623766f · DEC 19, 2026, \d{1,2}:04 [AP]M$/);
  });
  it("says when it's the dev server", () => {
    expect(buildLabel("623766f+changes", "")).toBe("BUILD 623766f+changes · DEV SERVER");
  });
  it("still names the commit if the time is unreadable", () => {
    expect(buildLabel("unknown", "not a date")).toBe("BUILD unknown");
  });
});
