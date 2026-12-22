import type { WalletLedger } from "@perfect-draw/shared";

type Entry = Pick<WalletLedger, "id" | "amountCents" | "balanceAfterCents">;

/** Do these entries, oldest first, run from a zero balance with every one landing on the balance it saved? */
function addsUp(rows: readonly Entry[]) {
  let balance = 0;
  return rows.every(row => {
    balance += row.amountCents;
    return Number.isSafeInteger(balance) && balance >= 0 && balance === row.balanceAfterCents;
  });
}

/** Are these entries, newest first, in the order of their ids? If not, `orderLedger` had to work the order out. */
export const followsIds = (rows: readonly Pick<Entry, "id">[]) => rows.every((row, index) => index === 0 || row.id < rows[index - 1].id);

/**
 * One wallet's entries, oldest first, or null if no order of them adds up. Ids follow the device clock, so entries made
 * after it was moved back sort too early (`byId` is false for those). Then the entries themselves give an order: each
 * one leads from the balance before it to the balance after it, so an order that adds up is a path from zero that uses
 * every entry once (an Eulerian trail, found with Hierholzer's algorithm). Several paths can fit when balances repeat, and
 * nothing saved tells which one happened: this one prefers the entry with the next id, which follows each stretch between
 * clock changes. The total is the same for all of them; a list that shows the order says it was worked out. Near-linear time.
 */
export function orderLedger<T extends Entry>(rows: readonly T[]): { rows: T[]; byId: boolean } | null {
  const sorted = [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (addsUp(sorted)) return { rows: sorted, byId: true };
  // The entries that start from each balance, by id. `skip[k]` leads past used entries to the first unused one at or after k.
  const leaving = new Map<number, { at: number[]; skip: number[] }>();
  sorted.forEach((row, index) => {
    const from = row.balanceAfterCents - row.amountCents;
    let list = leaving.get(from);
    if (!list) leaving.set(from, list = { at: [], skip: [0] });
    list.at.push(index); list.skip.push(list.at.length);
  });
  const take = (last: number) => {
    const list = leaving.get(last < 0 ? 0 : sorted[last].balanceAfterCents);
    if (!list) return -1;
    const { at, skip } = list;
    const unused = (k: number) => { while (skip[k] !== k) k = skip[k] = skip[skip[k]]; return k; };
    let low = 0, high = at.length;
    while (low < high) { const mid = (low + high) >> 1; if (at[mid] > last) high = mid; else low = mid + 1; }
    let k = unused(low);
    if (k === at.length) k = unused(0);
    if (k === at.length) return -1;
    skip[k] = k + 1;
    return at[k];
  };
  const path = [-1], done: T[] = [];
  while (path.length) {
    const last = path[path.length - 1], next = take(last);
    if (next >= 0) path.push(next);
    else { path.pop(); if (last >= 0) done.push(sorted[last]); }
  }
  done.reverse();
  // The search always ends; only a full path that really adds up counts.
  return done.length === sorted.length && addsUp(done) ? { rows: done, byId: false } : null;
}
