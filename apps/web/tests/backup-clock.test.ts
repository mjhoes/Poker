import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeHandFast, parseHand, resolveRound, standardVariant } from "@perfect-draw/engine";
import { getLibraryPayTable } from "@perfect-draw/paytables";
import { newId } from "@perfect-draw/shared";
import type { Records } from "@perfect-draw/shared";

/*
 * Backups and wallet balances on a device whose clock moves back between two wallet entries (a ship's time zone, a clock
 * set by hand). Entry ids follow the clock, so in files the app exported before this was handled they are out of order.
 */
const START = Date.parse("2026-12-20T20:00:00Z"), HOUR = 3_600_000, YEAR = 365 * 24 * HOUR;
/** An id made when the clock said `ms` (a UUIDv7: 48 bits of time, then random). */
const idAt = (ms: number) => { const time = ms.toString(16).padStart(12, "0"); return `${time.slice(0, 8)}-${time.slice(8)}-7${crypto.randomUUID().slice(15)}`; };
/** The app as it is after being closed and opened again: ids only keep going up while it stays open. */
async function launch() {
  vi.resetModules();
  const data = await import("../src/data/db"); await data.initializeDatabase();
  return {
    db: data.db, wallets: (await import("../src/services/wallets")).walletService, machines: (await import("../src/services/machines")).machineService,
    sessions: (await import("../src/services/sessions")).sessionService, backup: (await import("../src/services/backup")).backupService,
    createPlayService: (await import("../src/services/play")).createPlayService,
  };
}
type App = Awaited<ReturnType<typeof launch>>;
type Envelope = { tables: { wallets: Records["wallets"][]; walletLedger: Records["walletLedger"][]; sessions: Records["sessions"][] } };
let app: App;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  app = await launch();
  await app.db.transaction("rw", app.db.tables, async () => { for (const table of app.db.tables) await table.clear(); });
  app = await launch();
});
afterEach(() => { vi.useRealTimers(); app.db.close(); });

/** Plays hands that win the bet back (two aces kept) or lose it (one low card kept), so the same balances keep coming round. */
async function play(count: number) {
  const table = getLibraryPayTable("jacks-or-better-9-6"), hand = parseHand("Ah Ad 7c 5s 2d"), draws = parseHand("3c 8d 9h Jc 4s");
  const service = app.createPlayService(() => ({
    prepareRound: async (_id: string, coins: number) => ({
      analysis: analyzeHandFast(hand, standardVariant.valueVector(table, coins, {})),
      drawDecks: [[...draws, ...Array.from({ length: 52 }, (_, i) => i).filter(card => !hand.includes(card) && !draws.includes(card))]],
    }),
    resolveRound: async (cards: typeof hand, mask: number, decks: number[][], _id: string, coins: number) =>
      resolveRound(cards, mask, decks, table.familyId, standardVariant.valueVector(table, coins, {})),
  }) as never);
  const wallet = await app.wallets.create({ name: "Bankroll", initialCents: 10_000 });
  const machine = await app.machines.save({ name: "Jacks", paytableId: table.id, defaultWalletId: wallet.id, denominationCents: 25, coins: 5 });
  const session = await app.sessions.start({ machineId: machine.id, mode: "free_play" });
  await app.sessions.applyAction(session.id, { type: "feedback", feedbackMode: "silent_report" });
  let handId: string | null = null;
  for (let i = 0; i < count; i++) {
    const dealt = await service.deal(session.id, handId); handId = dealt.state.handId!;
    await app.sessions.applyAction(session.id, { type: "hold", heldMask: i % 3 ? 3 : 16, handId });
    await service.submit(session.id, handId);
  }
  return wallet;
}
/** The same backup with its wallet entries (saved in order) given the ids the earlier app gave them, under this clock. */
function underClock(text: string, clock: (index: number) => number) {
  const envelope = JSON.parse(text) as Envelope;
  const order = envelope.tables.walletLedger.sort((a, b) => a.id < b.id ? -1 : 1).map((row, index) => ({ ...row, id: idAt(clock(index)), createdAt: clock(index) }));
  envelope.tables.walletLedger = [...order].sort((a, b) => a.id < b.id ? -1 : 1);
  return envelope;
}
const clocks: Record<string, (index: number) => number> = {
  "back an hour once": index => START + index * 1000 - (index >= 20 ? HOUR : 0),
  "back to the middle of what was played": index => START + index * 1000 - (index >= 30 ? 15_500 : 0),
  "back several times, by hours and by years": index => START + index * 1000 - (index >= 45 ? 3 * YEAR : index >= 30 ? 5 * HOUR : index >= 12 ? HOUR : 0),
  "ahead by years and back again": index => START + index * 1000 + (index >= 10 && index < 25 ? 9 * YEAR : 0),
  "the same millisecond every time": () => START,
};
/** Newest first, every entry leads from the balance of the one before it, down to an empty wallet. */
function expectRunningBalances(rows: Records["walletLedger"][], balance: number) {
  expect(rows[0].balanceAfterCents).toBe(balance);
  rows.forEach((row, index) => expect(row.balanceAfterCents - row.amountCents).toBe(rows[index + 1]?.balanceAfterCents ?? 0));
}

describe("a clock that moves back", () => {
  it("leaves backups restorable and the wallet's activity in order", async () => {
    const wallet = await app.wallets.create({ name: "Bankroll", initialCents: 10_000 });
    for (const [back, cents] of [[HOUR, 500], [2 * HOUR, 700], [YEAR, 900]]) {
      vi.setSystemTime(START - back); app.db.close(); app = await launch();
      await app.wallets.topup({ walletId: wallet.id, amountCents: cents });
    }
    const other = await app.wallets.create({ name: "Trip" });
    await app.wallets.transfer({ fromId: wallet.id, toId: other.id, amountCents: 100 });
    const rows = await app.wallets.ledger(wallet.id);
    expect(rows.map(row => row.amountCents)).toEqual([-100, 900, 700, 500, 10_000]);
    expect(rows.map(row => row.id)).toEqual(rows.map(row => row.id).sort().reverse()); // new ids never go back within a wallet
    expect(rows[1].createdAt).toBe(START - YEAR); // the entry still says what the clock said
    const { text, problem } = await app.backup.prepare();
    expect(problem).toBeNull();
    await app.wallets.topup({ walletId: wallet.id, amountCents: 1 });
    await app.backup.import(text);
    expect(await app.wallets.ledger(wallet.id)).toEqual(rows);
  });

  it.each(Object.keys(clocks))("restores a file the earlier app exported (%s), and carries on from it", async name => {
    const wallet = await play(30), balance = (await app.db.records("wallets").get(wallet.id))!.balanceCents;
    const spare = await app.wallets.create({ name: "Spare", initialCents: 500 });
    await app.wallets.transfer({ fromId: spare.id, toId: wallet.id, amountCents: 500 });
    const envelope = underClock(await app.backup.export(), clocks[name]);
    envelope.tables.wallets.find(row => row.id === spare.id)!.deletedAt = START; // a removed wallet's entries are still checked
    await app.backup.import(JSON.stringify(envelope));
    expect(await app.db.records("walletLedger").count()).toBe(envelope.tables.walletLedger.length);
    expectRunningBalances(await app.wallets.ledger(wallet.id), balance + 500);
    await app.wallets.topup({ walletId: wallet.id, amountCents: 25 });
    const rows = await app.wallets.ledger(wallet.id);
    expect(rows[0].amountCents).toBe(25);
    expectRunningBalances(rows, balance + 525);
    expect((await app.backup.prepare()).problem).toBeNull();
  });

  it("still refuses a file with a missing, repeated or changed entry, and leaves the device's data alone", async () => {
    const wallet = await play(12);
    const good = JSON.stringify(underClock(await app.backup.export(), index => START + index * 1000 - (index >= 7 ? HOUR : 0)));
    await app.backup.import(good); // the untouched file restores
    const before = await Promise.all(app.db.tables.map(table => table.toArray()));
    const refuse = async (change: (tables: Envelope["tables"]) => void, message = /The (activity|balance) of the wallet "Bankroll" doesn't/) => {
      const envelope = JSON.parse(good) as Envelope; change(envelope.tables);
      await expect(app.backup.import(JSON.stringify(envelope))).rejects.toThrow(message);
    };
    const { walletLedger } = (JSON.parse(good) as Envelope).tables;
    for (let i = 0; i < walletLedger.length; i++) {
      await refuse(x => { x.walletLedger.splice(i, 1); });
      await refuse(x => { x.walletLedger.push({ ...x.walletLedger[i], id: newId() }); });
      await refuse(x => { x.walletLedger[i].amountCents += 25; });
      await refuse(x => { x.walletLedger[i].balanceAfterCents += 25; });
      await refuse(x => { x.walletLedger[i].amountCents += 25; x.walletLedger[i].balanceAfterCents += 25; });
    }
    await refuse(x => { x.walletLedger.push(x.walletLedger[0]); }, /duplicate walletLedger/);
    await refuse(x => { x.wallets[0].balanceCents += 25; });
    await refuse(x => { x.walletLedger[0].deletedAt = START; }, /cannot delete/);
    // A bet and a win that cancel out: with both gone the balances still chain, but the session's totals don't match.
    const win = walletLedger.find(row => row.type === "win" && walletLedger.filter(other => other.type === "win" && other.balanceAfterCents === row.balanceAfterCents).length > 1)!;
    const bet = walletLedger.find(row => row.type === "bet" && row.balanceAfterCents === win.balanceAfterCents - win.amountCents)!;
    await refuse(x => { x.walletLedger = x.walletLedger.filter(row => row.id !== win.id && row.id !== bet.id); }, /doesn't match the bets and wins of its sessions/);
    expect(await Promise.all(app.db.tables.map(table => table.toArray()))).toEqual(before);
    expectRunningBalances(await app.wallets.ledger(wallet.id), (await app.db.records("wallets").get(wallet.id))!.balanceCents);
  });

  it("keeps every entry as saved when more than one order adds up, and says the order was worked out", async () => {
    const { followsIds } = await import("../src/services/ledger-order");
    const wallet = await app.wallets.create({ name: "Bankroll", initialCents: 10_000 });
    expect(followsIds(await app.wallets.ledger(wallet.id))).toBe(true);
    // Two round trips from $100, by a $50 and by a $25: swapped, the balances still chain. The ids put the second first.
    const envelope = JSON.parse(await app.backup.export()) as Envelope, [first] = envelope.tables.walletLedger;
    const amounts = [[10_000, 10_000], [-5000, 5000], [5000, 10_000], [-2500, 7500], [2500, 10_000]], at = [0, 10, 11, 2, 3].map(minutes => START + minutes * 60_000);
    envelope.tables.walletLedger = amounts.map(([amountCents, balanceAfterCents], index) =>
      ({ ...first, type: index ? "adjust" as const : "topup" as const, id: idAt(at[index]), createdAt: at[index], amountCents, balanceAfterCents }));
    const inOrder = [...envelope.tables.walletLedger].sort((a, b) => a.id < b.id ? -1 : 1);
    await app.backup.import(JSON.stringify(envelope));
    // Either trip may be listed first, and nothing saved can tell; ids alone already chain here, as they always did.
    expect(await app.db.records("walletLedger").toArray()).toEqual(inOrder);
    expect(followsIds(await app.wallets.ledger(wallet.id))).toBe(true);
    // With the first trip split by the clock change, ids no longer chain: the list has to be worked out, and is marked so.
    envelope.tables.walletLedger[2] = { ...envelope.tables.walletLedger[2], id: idAt(START + 60_000), createdAt: START + 60_000 };
    await app.backup.import(JSON.stringify(envelope));
    const rows = await app.wallets.ledger(wallet.id);
    expectRunningBalances(rows, 10_000);
    expect(followsIds(rows)).toBe(false);
    expect((await app.db.records("walletLedger").toArray()).map(row => [row.id, row.createdAt, row.amountCents, row.balanceAfterCents]).sort())
      .toEqual(envelope.tables.walletLedger.map(row => [row.id, row.createdAt, row.amountCents, row.balanceAfterCents]).sort());
    expect((await app.db.records("wallets").get(wallet.id))!.balanceCents).toBe(10_000);
  });

  it("orders 50,000 entries that share a few balances in near-linear time", async () => {
    const { orderLedger } = await import("../src/services/ledger-order");
    let balance = 0;
    const rows = Array.from({ length: 50_000 }, (_, index) => {
      const amountCents = index === 0 ? 1000 : index % 2 ? -125 : 125;
      balance += amountCents;
      return { id: idAt(START + index * 10 - Math.floor(index / 9000) * 45_000), amountCents, balanceAfterCents: balance };
    });
    const shuffled = [...rows].sort((a, b) => a.id < b.id ? -1 : 1), started = performance.now();
    const ordered = orderLedger(shuffled)!;
    expect(performance.now() - started).toBeLessThan(2000); // about 0.1 s; trying every entry at a balance would take minutes
    expect(ordered.byId).toBe(false);
    let running = 0;
    for (const row of ordered.rows) { running += row.amountCents; if (row.balanceAfterCents !== running) throw new Error("out of order"); }
    expect(new Set(ordered.rows).size).toBe(rows.length);
    expect(orderLedger(shuffled.slice(1))).toBeNull();
  });
});

it("says when a backup couldn't be restored, still makes the file, and doesn't count it as a backup", async () => {
  const wallet = await play(3);
  const [row] = await app.wallets.ledger(wallet.id);
  await app.db.records("walletLedger").delete(row.id);
  const { text, problem } = await app.backup.prepare();
  expect(problem).toMatch(/wallet "Bankroll" doesn't/);
  expect((JSON.parse(text) as Envelope).tables.walletLedger).toHaveLength(await app.db.records("walletLedger").count());
  await expect(app.backup.import(text)).rejects.toThrow(problem!);
  await app.backup.export();
  expect((await app.db.records("profile").get("local"))?.prefs).toMatchObject({ lastBackupAt: null, lastBackupDecisionCount: 0 });
});

it("explains a file it can't read without repeating what's in it", async () => {
  await expect(app.backup.import('{"tables": {"secret note')).rejects.toThrow(/^The file is damaged, cut short or not a backup\.$/);
  await expect(app.backup.import('{"format":"secret note"}')).rejects.toThrow(/^The file isn't a Perfect Draw backup, or some of its records are damaged\.$/);
});
