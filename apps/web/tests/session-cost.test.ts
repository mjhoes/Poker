import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { analyzeHandFast, parseHand, resolveRound, standardVariant } from "@perfect-draw/engine";
import { getLibraryPayTable } from "@perfect-draw/paytables";
import { db, initializeDatabase } from "../src/data/db";
import { machineService } from "../src/services/machines";
import { walletService } from "../src/services/wallets";
import { sessionService } from "../src/services/sessions";
import { createPlayService } from "../src/services/play";
import { betShare } from "../src/components/ui/BetShare";
import { drilledCredits, wageredCredits } from "../src/table/SessionCost";

const table = getLibraryPayTable("jacks-or-better-9-6"), hand = parseHand("7c 7d Ks 4h 2c");
const BEST = 0b00011, KICKER = 0b00111;
beforeEach(async () => {
  await db.transaction("rw", db.tables, async () => { for (const item of db.tables) await item.clear(); });
  await initializeDatabase();
});
async function setup(mode: "free_play" | "drill", lines: 1 | 3 = 1) {
  const play = createPlayService(() => ({
    prepareRound: async (_id: string, coins: number, count: number) => ({ analysis: analyzeHandFast(hand, standardVariant.valueVector(table, coins, {})),
      drawDecks: Array.from({ length: count }, () => Array.from({ length: 52 }, (_, i) => i).filter(card => !hand.includes(card))) }),
    resolveRound: async (cards, mask, decks, _id, coins) => resolveRound(cards, mask, decks, table.familyId, standardVariant.valueVector(table, coins, {})),
  }));
  const wallet = await walletService.create({ name: "Test", initialCents: 100_000 });
  const machine = await machineService.save({ name: "Test", paytableId: table.id, defaultWalletId: wallet.id, denominationCents: 25, coins: 5, lines });
  const { id } = await sessionService.start({ machineId: machine.id, mode });
  const current = async () => (await db.records("sessions").get(id))!;
  const deal = async (coins: number) => {
    await sessionService.applyAction(id, { type: "bet", coins });
    return (await play.deal(id, (await current()).state.handId)).state.handId!;
  };
  const answer = async (coins: number, mask: number) => {
    const handId = await deal(coins);
    await sessionService.applyAction(id, { type: "hold", heldMask: mask, handId });
    const sent = await play.submit(id, handId);
    if (sent.state.phase !== "complete") await play.submit(id, handId, true);
  };
  return { id, current, deal, answer, decisions: () => db.records("decisions").where("sessionId").equals(id).toArray() };
}

describe("what a session's cost is a share of", () => {
  it("follows the bet through a Free Play session, on every line, without the hand in play", async () => {
    const { current, deal, answer } = await setup("free_play", 3);
    expect(wageredCredits(await current())).toBeNull(); // nothing graded yet
    await answer(5, KICKER);
    await answer(1, BEST);
    await answer(2, KICKER);
    expect(wageredCredits(await current())).toBe((5 + 1 + 2) * 3);
    await deal(5); // paid for, not graded
    const session = await current();
    expect(session.summary.coinInCents).toBe((5 + 1 + 2 + 5) * 3 * 25);
    expect(wageredCredits(session)).toBe(24);
    // The mistake costs the same share of either bet, so over all three hands it is 7 parts in 8 of that.
    const one = await db.records("decisions").toArray().then(rows => rows.find(row => row.coins === 5 && row.evLoss > 0)!);
    expect(session.summary.evLost / 24).toBeCloseTo(one.evLoss / 5 * 7 / 8, 10);
  });
  it("adds up the bets a drill was graded at, though nothing is wagered, and only when every hand is kept", async () => {
    const { current, answer, decisions } = await setup("drill");
    await answer(5, KICKER);
    await answer(5, BEST);
    const session = await current(), rows = await decisions();
    expect(session.summary.coinInCents).toBe(0);
    expect(drilledCredits(session, rows)).toBe(10);
    expect(betShare(session.summary.evLost, 10)).toBe(betShare(rows.find(row => row.evLoss > 0)!.evLoss / 2, 5));
    expect(drilledCredits(session, [...rows, { ...rows[0], isCorrection: true }])).toBe(10); // a retry is not another hand
    expect(drilledCredits(session, rows.slice(1))).toBeNull(); // a hand was archived: dollars only
    expect(drilledCredits(session, [])).toBeNull();
  });
  it("gives no share when an old session's coin-in can't be what its hands cost", async () => {
    const { current, answer } = await setup("free_play");
    await answer(5, KICKER);
    const session = await current(), summary = session.summary;
    expect(wageredCredits({ ...session, summary: { ...summary, coinInCents: 0 } })).toBeNull();
    expect(wageredCredits({ ...session, summary: { ...summary, coinInCents: 130 } })).toBeNull();
    expect(wageredCredits({ ...session, summary: { ...summary, hands: 2 } })).toBe(5); // 2 hands could be 2 and 3 coins
    expect(wageredCredits({ ...session, summary: { ...summary, hands: 6 } })).toBeNull();
  });
});
