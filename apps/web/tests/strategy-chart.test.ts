import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, initializeDatabase } from "../src/data/db";
import { backupService } from "../src/services/backup";
import { preferencesService } from "../src/services/preferences";
import { chooseStrategyChart, startAppStore, useAppStore } from "../src/state/app-store";
import { chartFiguresText } from "../src/training/chart-text";

const saved = async () => (await db.records("profile").get("local"))?.prefs.strategyChart;
const shown = () => useAppStore.getState().strategyChart;
beforeAll(startAppStore);
beforeEach(async () => {
  vi.restoreAllMocks();
  await db.transaction("rw", db.tables, async () => { for (const table of db.tables) await table.clear(); });
  await initializeDatabase();
  await vi.waitFor(() => { expect(useAppStore.getState().ready).toBe(true); expect(shown()).toBe("Beginner"); });
});

describe("the player's strategy chart", () => {
  it("starts on Beginner for a new profile and one saved before the choice existed", async () => {
    expect(await saved()).toBe("Beginner");
    const profile = (await db.records("profile").get("local"))!;
    const { strategyChart: _chart, ...prefs } = profile.prefs;
    await db.records("profile").put({ ...profile, prefs: { ...prefs, deckColors: "four" } as typeof profile.prefs });
    await vi.waitFor(() => expect(useAppStore.getState().deckColors).toBe("four"));
    expect(shown()).toBe("Beginner");
    await chooseStrategyChart("Intermediate"); // saved beside the older preferences
    expect((await db.records("profile").get("local"))!.prefs).toMatchObject({ strategyChart: "Intermediate", deckColors: "four" });
  });
  it("travels with a backup; one from before the choice existed restores as Beginner", async () => {
    await chooseStrategyChart("Expert");
    const backup = await backupService.export();
    await chooseStrategyChart("Intermediate");
    await backupService.import(backup);
    expect(await saved()).toBe("Expert");
    await vi.waitFor(() => expect(shown()).toBe("Expert"));

    const older = JSON.parse(backup);
    delete older.tables.profile[0].prefs.strategyChart;
    await backupService.import(JSON.stringify(older));
    await vi.waitFor(() => expect(shown()).toBe("Beginner"));
  });
  it("shows at once and never goes back to the previous chart while it's saved", async () => {
    const seen: string[] = [];
    const stop = useAppStore.subscribe(state => { if (seen.at(-1) !== state.strategyChart) seen.push(state.strategyChart); });
    try {
      // Another change's database read is under way as each choice is made, and the choice waits behind that write.
      for (const [chart, deck] of [["Expert", "four"], ["Intermediate", "two"], ["Beginner", "four"], ["Expert", "two"]] as const) {
        const other = preferencesService.setDeckColors(deck);
        await new Promise(resolve => setTimeout(resolve, 1));
        const choice = chooseStrategyChart(chart);
        expect(shown()).toBe(chart);
        await Promise.all([other, choice, preferencesService.setDealSpeed(deck === "two" ? "fast" : "normal")]);
        expect(await saved()).toBe(chart);
      }
      await vi.waitFor(() => expect(useAppStore.getState().dealSpeed).toBe("fast"));
      expect(seen).toEqual(["Expert", "Intermediate", "Beginner", "Expert"]);
    } finally { stop(); }
  });
  it("two quick choices end on the last one", async () => {
    await Promise.all([chooseStrategyChart("Expert"), chooseStrategyChart("Intermediate")]);
    expect(await saved()).toBe("Intermediate");
    expect(shown()).toBe("Intermediate");
  });
  it("an earlier choice that finishes saving doesn't show again over a later one", async () => {
    let release = () => {};
    const waiting = new Promise<void>(resolve => { release = resolve; }), save = preferencesService.setStrategyChart;
    const first = chooseStrategyChart("Expert");
    vi.spyOn(preferencesService, "setStrategyChart").mockImplementationOnce(async chart => { await waiting; await save(chart); });
    const second = chooseStrategyChart("Intermediate");
    await first;
    expect(shown()).toBe("Intermediate");
    release(); await second;
    expect(await saved()).toBe("Intermediate");
    expect(shown()).toBe("Intermediate");
  });
  it("one that can't be saved is reported and goes back to the saved chart", async () => {
    await chooseStrategyChart("Expert");
    vi.spyOn(preferencesService, "setStrategyChart").mockRejectedValueOnce(new Error("Storage is full"));
    await expect(chooseStrategyChart("Beginner")).rejects.toThrow("Storage is full");
    expect(shown()).toBe("Expert");
  });
  it("is described by its own lines and returns", () => {
    expect(chartFiguresText({ lineCount: 60, returnPct: 100.1576, optimalReturnPct: 100.1726 }))
      .toBe("Your chart everywhere in the app: 60 lines. Followed exactly, it returns 100.158% (perfect play: 100.173%).");
  });
});
