import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, initializeDatabase } from "../src/data/db";
import { casinoService, freePlayDecisions, programService, rewardService, tripService } from "../src/services/cruise";
import { newId } from "@perfect-draw/shared";
import { backupService } from "../src/services/backup";
import { estimateFor, pointsEarned, rollup, sessionCoinIn, toCsv } from "../src/cruise/economics";

let clock = new Date("2026-12-01T20:00:00").getTime();
beforeEach(async () => {
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  await db.transaction("rw", db.tables, async () => { for (const table of db.tables) await table.clear(); });
  await initializeDatabase();
});
afterEach(() => { vi.restoreAllMocks(); });
const advance = (minutes: number) => { clock += minutes * 60_000; };

async function trip() {
  const [program] = await programService.list();
  return { program, trip: await tripService.save({ programId: program.id, shipName: "Wonder", sailStart: "2026-12-01", sailEnd: "2026-12-04", targetPoints: 2500 }) };
}

describe("rewards programs", () => {
  it("seeds Club Royale once: $15 a point, carryover, free play earns nothing; all editable", async () => {
    await Promise.all([initializeDatabase(), initializeDatabase()]);
    const programs = await programService.list();
    expect(programs).toHaveLength(1);
    expect(programs[0]).toMatchObject({ name: "Royal Caribbean Club Royale", dollarsPerPoint: 15, rounding: "carryover", freePlayEarnsPoints: false, isBuiltIn: true });
    const edited = await programService.save({ ...programs[0], dollarsPerPoint: 10 }, programs[0].id);
    expect(edited.dollarsPerPoint).toBe(10);
    expect(edited.isBuiltIn).toBe(true);
    await expect(programService.save({ ...programs[0], tiers: [{ name: "B", points: 10 }, { name: "A", points: 5 }] }, programs[0].id)).rejects.toThrow("lowest to highest");
  });
});

describe("trips", () => {
  it("make a day per date, keep planned days when the dates change, and delete with their sessions and rewards", async () => {
    const { program, trip: saved } = await trip();
    expect(saved.days.map(day => day.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    const port = saved.days.map(day => day.date === "2026-12-02" ? { ...day, type: "port" as const, casinoHoursPlanned: 1 } : day);
    await tripService.save({ ...saved, days: port }, saved.id);
    const longer = await tripService.save({ ...saved, days: undefined, sailEnd: "2026-12-05" }, saved.id);
    expect(longer.days).toHaveLength(5);
    expect(longer.days[1]).toEqual({ date: "2026-12-02", type: "port", casinoHoursPlanned: 1 });
    await expect(tripService.save({ ...saved, sailEnd: "2026-11-30" })).rejects.toThrow("end on or after");

    const session = await casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5 });
    await rewardService.add({ programId: program.id, tripId: saved.id, description: "Free balcony cruise", type: "cruise", valueCents: 150_000, receivedAt: clock });
    await expect(tripService.remove(saved.id)).rejects.toThrow("Cash out");
    await casinoService.close(session.id, { cashOutCents: 0 });
    await tripService.remove(saved.id);
    expect(await tripService.list()).toEqual([]);
    expect(await casinoService.list()).toEqual([]);
    expect(await rewardService.list()).toEqual([]);
  });
});

describe("live casino session", () => {
  it("times play from timestamps, excluding pauses, and survives a reload (it is all in the database)", async () => {
    const { trip: saved } = await trip();
    const session = await casinoService.start({ tripId: saved.id, gameName: "9/6 Jacks", denominationCents: 25, coins: 5, cashInCents: 30_000, pointsBefore: 1000 });
    await expect(casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5 })).rejects.toThrow("already running");
    advance(30);
    await casinoService.pause(session.id, "hand_pay", 125_000);
    await expect(casinoService.pause(session.id, "drink")).rejects.toThrow("already paused");
    advance(20); // waiting for the hand pay: not play time
    await casinoService.resume(session.id);
    advance(30);
    await casinoService.addCash(session.id, 10_000);
    await casinoService.pointsNow(session.id, 1080);
    await expect(casinoService.pointsNow(session.id, 900)).rejects.toThrow("can't be lower");
    advance(10);

    const reloaded = (await casinoService.live())!;
    expect(reloaded.jackpots).toEqual([{ amountCents: 125_000, at: expect.any(Number) }]);
    expect(reloaded.timeSegments).toHaveLength(2);
    expect(reloaded.timeSegments[0].pauseReason).toBe("hand_pay");

    const closed = await casinoService.close(session.id, { pointsAfter: 1100, cashOutCents: 155_000, freePlayUsedCents: 2000 });
    expect(closed.activeMs).toBe(70 * 60_000);
    expect(closed.coinInSource).toBe("points");
    expect(await casinoService.live()).toBeUndefined();
    await expect(casinoService.addCash(session.id, 100)).rejects.toThrow("already been cashed out");

    const [program] = await programService.list();
    expect(sessionCoinIn(closed, program)).toEqual({ cents: 150_000, source: "points", withinCents: 1500 });
    const total = rollup([closed], program, pointsEarned([closed], program), () => ({ optimalPct: 99.54, effectivePct: 99.54, basis: "optimal" as const }));
    expect(total).toMatchObject({ points: 100, netCents: 115_000, hands: 1216 }); // ($1,500 + $20 free play) ÷ $1.25
    expect(total.unmeasuredSessions).toBe(1);
  });
  it("estimates coin-in from time × pace × bet; free play comes off on read, per the program's rule", async () => {
    const { program, trip: saved } = await trip();
    // Replit's PR #7 case: an hour at 600 hands/hr, $1.25 a hand, $100 of free play.
    const session = await casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5, cashInCents: 20_000 });
    advance(60);
    const closed = await casinoService.close(session.id, { cashOutCents: 15_000, freePlayUsedCents: 10_000, estimateHandsPerHour: 600 });
    expect(closed.coinInSource).toBe("estimate");
    expect(closed.coinInCents).toBe(75_000); // all play is stored
    expect(sessionCoinIn(closed, program).cents).toBe(65_000); // free play earns nothing
    expect(sessionCoinIn(closed, { ...program, freePlayEarnsPoints: true }).cents).toBe(75_000);
    const edited = await casinoService.edit(session.id, { cashInCents: 20_000, cashOutCents: 15_000, freePlayUsedCents: 0, handsCount: 300, notes: "" });
    expect(edited.coinInSource).toBe("hands");
  });
  it("works out an estimate when a correction removes a session's point readings, instead of keeping a zero", async () => {
    const { program, trip: saved } = await trip();
    const session = await casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5, cashInCents: 20_000, pointsBefore: 100 });
    advance(12); // 12 minutes at 600 hands/hr = 120 hands × $1.25 = $150
    const closed = await casinoService.close(session.id, { pointsAfter: 110, cashOutCents: 15_000 });
    expect([closed.coinInSource, closed.coinInCents]).toEqual(["points", 0]);
    const edited = await casinoService.edit(session.id, { cashInCents: 20_000, cashOutCents: 15_000, freePlayUsedCents: 0, notes: "", estimateHandsPerHour: 600 });
    expect(edited.coinInSource).toBe("estimate");
    expect(sessionCoinIn(edited, program).cents).toBe(15_000);
    // The same preview figure the correction dialog shows, and an existing estimate is kept on later corrections.
    expect(estimateFor(closed, closed.activeMs, 600)).toBe(15_000);
    const again = await casinoService.edit(session.id, { cashInCents: 20_000, cashOutCents: 14_000, freePlayUsedCents: 0, notes: "", estimateHandsPerHour: 900 });
    expect(again.coinInCents).toBe(15_000);
  });
  it("cashes out in one write: total cash in and both point readings as entered, or nothing at all", async () => {
    const { program, trip: saved } = await trip();
    const session = await casinoService.start({ tripId: saved.id, denominationCents: 100, coins: 5, cashInCents: 10_000, pointsBefore: 1800 });
    advance(60);
    const live = await casinoService.pointsNow(session.id, 1850);
    const readings = { cashInCents: 20_000, cashOutCents: 15_000, pointsBefore: 1800, pointsAfter: 1960 };
    await expect(casinoService.close(session.id, { ...readings, pointsBefore: 2000 })).rejects.toThrow("Points can't be lower than the 2,000 you started with.");
    await expect(casinoService.close(session.id, { ...readings, cashInCents: 9_000 })).rejects.toThrow("Cash in can only go up while playing");
    // A failed save (say, a full disk) changes nothing either, so the retry can't add the cash twice.
    const table = db.table("casinoSessions"), full = () => { throw new Error("QuotaExceededError"); };
    table.hook("updating", full);
    await expect(casinoService.close(session.id, readings)).rejects.toThrow("QuotaExceededError");
    table.hook("updating").unsubscribe(full);
    expect(await casinoService.live()).toEqual(live);

    // Both readings are final, so the start can be corrected past the mid-session reading of 1,850.
    const closed = await casinoService.close(session.id, { ...readings, pointsBefore: 1860 });
    expect(closed).toMatchObject({ cashInCents: 20_000, cashOutCents: 15_000, pointsBefore: 1860, pointsAfter: 1960, coinInSource: "points", coinInCents: 0 });
    expect(sessionCoinIn(closed, program).cents).toBe(150_000);
    await expect(casinoService.close(session.id, readings)).rejects.toThrow("already been cashed out");
  });
  it("drops a mid-session reading cleared at cash-out (null), and keeps readings that aren't given", async () => {
    const { program, trip: saved } = await trip();
    const start = { tripId: saved.id, denominationCents: 100, coins: 5, cashInCents: 10_000, pointsBefore: 1960 };
    const cleared = await casinoService.start(start);
    advance(60);
    await casinoService.pointsNow(cleared.id, 1970);
    const closed = await casinoService.close(cleared.id, { cashOutCents: 5_000, pointsAfter: null, estimateHandsPerHour: 600 });
    expect(closed).toMatchObject({ cashInCents: 10_000, pointsBefore: 1960, coinInSource: "estimate" });
    expect(closed.pointsAfter).toBeUndefined();
    expect(sessionCoinIn(closed, program)).toMatchObject({ cents: 300_000, source: "estimate" });

    const kept = await casinoService.start(start);
    await casinoService.pointsNow(kept.id, 1970);
    expect(await casinoService.close(kept.id, { cashOutCents: 5_000 })).toMatchObject({ pointsBefore: 1960, pointsAfter: 1970, coinInSource: "points" });
    const unread = await casinoService.start(start);
    expect((await casinoService.close(unread.id, { cashOutCents: 0, pointsBefore: null })).pointsBefore).toBeUndefined();
  });
  it("corrects a session with one point reading: coin-in from hands, else the estimate, never a zero", async () => {
    const { program, trip: saved } = await trip();
    const session = await casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5, cashInCents: 20_000, pointsBefore: 1200 });
    advance(60);
    const closed = await casinoService.close(session.id, { cashOutCents: 15_000, pointsAfter: null, estimateHandsPerHour: 600 });
    const readings = { cashInCents: 25_000, cashOutCents: 15_000, pointsBefore: 1200 };
    const edited = await casinoService.edit(session.id, { ...readings, estimateHandsPerHour: 900 });
    expect(edited).toMatchObject({ cashInCents: 25_000, pointsBefore: 1200, coinInSource: "estimate", coinInCents: closed.coinInCents });
    // The lone reading counts for nothing: 600 hands × $1.25 = $750 of coin-in, 50 points at $15.
    const points = pointsEarned([edited], program);
    expect(rollup([edited], program, points, () => null)).toMatchObject({ coinInCents: 75_000, points: 50, hands: 600, netCents: -10_000, coinInBySource: { estimate: 75_000, points: 0 } });
    expect(toCsv([[edited.pointsBefore, edited.pointsAfter, sessionCoinIn(edited, program).source]])).toBe("1200,,estimate\r\n");

    expect(await casinoService.edit(session.id, { ...readings, handsCount: 300 })).toMatchObject({ coinInSource: "hands", coinInCents: 0 });
    // From two readings (stored coin-in 0) down to one: worked out from the time played, as the preview shows.
    await casinoService.edit(session.id, { ...readings, pointsAfter: 1300 });
    const { pointsBefore: _, ...after } = readings;
    const one = await casinoService.edit(session.id, { ...after, pointsAfter: 1300, estimateHandsPerHour: 600 });
    expect(one).toMatchObject({ pointsAfter: 1300, coinInSource: "estimate", coinInCents: 75_000 });
    expect(one.pointsBefore).toBeUndefined();
  });
  it("refuses to cash out or correct a session that changed since the dialog read it", async () => {
    const { trip: saved } = await trip();
    const seen = await casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5, cashInCents: 10_000 });
    advance(1);
    const changed = await casinoService.addCash(seen.id, 5_000);
    await expect(casinoService.close(seen.id, { cashInCents: 10_000, cashOutCents: 0 }, seen.updatedAt)).rejects.toThrow("This session just changed");
    expect(await casinoService.live()).toEqual(changed);
    const closed = await casinoService.close(seen.id, { cashInCents: 15_000, cashOutCents: 0 }, changed.updatedAt);
    advance(1);
    const corrected = await casinoService.edit(seen.id, { cashInCents: 15_000, cashOutCents: 2_000 }, closed.updatedAt);
    await expect(casinoService.edit(seen.id, { cashInCents: 15_000, cashOutCents: 3_000 }, closed.updatedAt)).rejects.toThrow("This session just changed");
    expect((await casinoService.list())[0]).toEqual(corrected);
  });

  it("tells changes apart that land in the same millisecond, or after the clock moved back", async () => {
    const { trip: saved } = await trip();
    for (const minutes of [0, -30]) {
      const session = await casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5, cashInCents: 10_000 });
      advance(60);
      const seen = await casinoService.addCash(session.id, 1_000);
      advance(minutes);
      const changed = await casinoService.addCash(session.id, 1_000);
      expect(changed.updatedAt).toBeGreaterThan(seen.updatedAt);
      const readings = { cashInCents: 12_000, cashOutCents: 0 };
      await expect(casinoService.close(session.id, readings, seen.updatedAt)).rejects.toThrow("This session just changed");
      const closed = await casinoService.close(session.id, readings, changed.updatedAt);
      await casinoService.edit(session.id, { ...readings, cashOutCents: 500 }, closed.updatedAt);
      await expect(casinoService.edit(session.id, readings, closed.updatedAt)).rejects.toThrow("This session just changed");
    }
  });
});

it("backs up and restores the cruise records", async () => {
  const { program, trip: saved } = await trip();
  const session = await casinoService.start({ tripId: saved.id, denominationCents: 25, coins: 5, pointsBefore: 10 });
  advance(5);
  await casinoService.close(session.id, { pointsAfter: 20, cashOutCents: 0 });
  await rewardService.add({ programId: program.id, description: "Free play", type: "freeplay", valueCents: 10_000, receivedAt: clock });
  const text = await backupService.export();
  await tripService.remove(saved.id);
  await backupService.import(text);
  expect(await tripService.list()).toHaveLength(1);
  expect((await casinoService.list())[0]).toMatchObject({ pointsBefore: 10, pointsAfter: 20 });
  expect(await rewardService.list()).toHaveLength(1);
});

describe("Free Play hands for the pace trade-off (PR #8 review)", () => {
  const session = (id: string, mode: string, status: string, feedbackMode = "warn_before_draw") =>
    ({ id, mode, status, deletedAt: null, updatedAt: 0, state: { feedbackMode } });
  const decision = (sessionId: string, createdAt: number, extra: Record<string, unknown> = {}) =>
    ({ id: newId(), sessionId, createdAt, isCorrection: false, deletedAt: null, updatedAt: createdAt, ...extra });
  it("keeps closed Free Play history when far more drill decisions are newer, and doesn't count corrections", async () => {
    const free = newId(), drill = newId();
    await db.table("sessions").bulkAdd([session(free, "free_play", "closed"), session(drill, "drill", "active")]);
    await db.table("decisions").bulkAdd([
      decision(free, 1000), decision(free, 2000), decision(free, 3000), decision(free, 3500, { isCorrection: true }),
      ...Array.from({ length: 10_001 }, (_, index) => decision(drill, 10_000 + index)),
    ]);
    const { decisions } = await freePlayDecisions();
    expect(decisions.map(row => row.createdAt)).toEqual([3000, 2000, 1000]);
    expect((await freePlayDecisions(2)).decisions.map(row => row.createdAt)).toEqual([3000, 2000]);
  });
  it("holds back an open quiet session's hands until it closes; other open sessions count", async () => {
    const quiet = newId(), shown = newId();
    await db.table("sessions").bulkAdd([session(quiet, "free_play", "active", "silent_report"), session(shown, "free_play", "active", "show_after_draw")]);
    await db.table("decisions").bulkAdd([decision(quiet, 1000), decision(quiet, 2000), decision(shown, 3000)]);
    expect(await freePlayDecisions()).toMatchObject({ withheld: 2, decisions: [{ sessionId: shown }] });
    await db.table("sessions").update(quiet, { status: "closed" });
    expect(await freePlayDecisions()).toMatchObject({ withheld: 0 });
    expect((await freePlayDecisions()).decisions).toHaveLength(3);
  });
});
