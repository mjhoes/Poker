# Review instructions

Perfect Draw teaches people how to play video poker, and they trust what it tells them. So failure here means one of:

- **A wrong number taught as right**: an expected value, a best hold, a pay or a strategy line the engine didn't
  produce, or produced for the wrong cards, pay table or bet.
- **A player's history lost or rewritten**: saved sessions, decisions, wallets or training progress that no longer
  load, or a correction that erases the original mistake or changes a paid hand's outcome.
- **A key leaked**: a player's AI key stored without "Remember keys" on, or written to a backup, a log or a request
  to anyone but its provider.

Each of those is always **Important**.

## How to report

- Back every claim about behavior with a file and a line.
- If a bug is part of a pattern, say so and list the other places, so every case gets fixed.
- Two levels only: **Important** (wrong behavior, lost data, broken flow or layout, accessibility regression) and
  **Nit** (style, naming, wording, comments). Report five nits at most.
- On a later round, review what changed since your last review. Don't reopen what was already settled.

## Where to look harder

- **`packages/engine`**: results must stay deterministic. Hold masks from the canonical index have to be mapped back
  to the player's card order. Full-game values are per unit bet (divided by `betCoins`). A change to what the engine
  produces should come with updated snapshots and a passing `pnpm precompute:check`.
- **The AI coach (`apps/web/src/ai`)**: models explain the engine's numbers; they never compute or correct one. A
  reply whose numbers don't match must not be shown. Keys stay in memory unless remembered, and nothing may show a
  key as saved or forgotten before IndexedDB says so (CI caught "Forget key" doing that).
- **Saved records (`packages/shared/src/records.ts`, `apps/web/src/data`)**: new fields need schema defaults so
  older data loads. Look for writes that half-finish outside a transaction.
- **Play and training services**: a retry, an assisted correction or "Use best hold" must keep the original
  decision as the player made it. Wallet balances and the ledger have to agree.
- **Layouts**: phones are the main screen. Check 390, 375 and 320 px wide, including inside boxes with
  `overflow: hidden`, where clipping doesn't widen the page (the hold breakdown was cut off that way). Text hidden on
  phones has to stay readable by screen readers: clip it like `.visually-hidden`, never `display: none`.
- **Accessible names**: e2e tests select by role and name, so renaming a button or heading is a behavior change and
  needs its tests updated in the same PR.

## Skip

- Anything CI already checks: the precompute check, types, unit tests, the web build, e2e and screenshot results.
  CI is required, so a red PR can't merge.
- `pnpm-lock.yaml`, the generated analysis assets, and the pixels in `apps/web/e2e/__screenshots__`. Baselines are
  made in CI's Playwright image; do check that a PR only changes the ones its description says it meant to.
- Local screenshot or `@timing` differences on the Repl. They come from the machine, not the change.
