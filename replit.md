# Perfect Draw on Replit

## Run locally

- Start the web app with `pnpm dev`.
- Build the static site, including all precomputed analyses, with `pnpm build`.
- Run engine and precomputed-asset tests with `pnpm test`.
- Run engine, assets, client, and build-script type checks with `pnpm typecheck`.
- Generate/refresh analysis assets for development with `pnpm precompute`.
- Verify generated assets and their hashes with `pnpm precompute:check`.

The web app is served by Vite on port 5000. The Replit development workflow runs
the web client; production publishing uses a Static Deployment from
`apps/web/dist`.

## Checks and CI

- `bash scripts/check.sh` runs the pre-PR checks (precompute check, typecheck, unit tests, web build, and that the
  built app still updates safely: `scripts/check-updates.mjs`).
- GitHub Actions (`.github/workflows/ci.yml`) runs it on every PR, plus the e2e suite and the screenshot suite in
  the `mcr.microsoft.com/playwright:v1.65.1-noble` image. The `@timing` test runs there as a separate, non-blocking
  step.
- Screenshot baselines are made in that image, so a different machine (this Repl included) can see small
  font-rendering differences. Trust the CI `visual` job over a local run; `.claude/skills/verify/SKILL.md` shows how
  to regenerate baselines in the image.
- Playwright starts the dev server itself unless `REPLIT_DEV_DOMAIN` is set, in which case it uses the Repl's.
- `CLAUDE.md` holds the short version of these notes for Claude Code sessions.
- `REVIEW.md` is the checklist for reviewing PRs: what counts as Important here, where to look harder, and what to
  skip because CI covers it.
- The footer on every screen shows the running build: `BUILD <commit> · <build time>` (or `DEV SERVER`). The commit
  gets `+changes` when the working tree had edits. After a merge, the published app should show the merge commit or
  later. An open app keeps its version until "Update now" in the header is tapped or it is fully closed (every tab)
  and reopened; reloading a tab isn't enough. See "App updates" under "iPhone Home Screen app". The
  screenshot suite hides the stamp (`e2e/visual-hide.css`) so baselines don't change with each commit.

## Analysis assets

The source library has eight pay tables. `pnpm precompute` deterministically
generates gzip-compressed training indices in `packages/precomputed/assets/` and
copies them to `apps/web/public/analyses/`. Vite includes those files in the
static production build. Development serves them at `/analyses/` after
generation. Large reproducible outputs are excluded from Git and publishing
source uploads; the production build regenerates them.

`@perfect-draw/precomputed` exports a small manifest loader and a lazy single-table
loader. It verifies engine version, schema, and SHA-256 integrity before returning
an index. These static assets contain no user data and require no backend.
Analyses are lazy-loaded and cached in IndexedDB by the engine worker.

Versioned analysis payloads include hold categories, three memorization tiers,
an internal Reference policy (the former detailed Expert), and Perfect.
Beginner uses ≤15 printed lines (20 for Deuces) of ordered level-0 rules, not coarse buckets;
Expert uses ≤60 lines (75 for Deuces) and ≤15 penalty refinements/exceptions. Every chart's
return is measured by replaying that chart, never by perfect play. Only Perfect
selects the engine optimum directly. Generation returns measured misses with
`meetsTarget: false`; only precompute enforces library build targets: Expert
gap ≤0.03 pp for every table; Beginner ≤0.15 pp for JoB/Bonus/BPD and ≤0.35 pp
for Double Bonus/DDB/Deuces, plus Reference validation for all tables.
Reference is not a chart to memorize. Engine and precomputed-library
tests store reviewable snapshots including actual gaps for every library table.

Engine EVs use total returned coins. Full-game analysis explicitly divides by
`betCoins`; its variance is single-line variance per unit bet. Canonical-index
hold masks must be remapped to the user's original card order before use.

## Project constraints

- Keep the MVP client-only: no backend server, database server, or login.
- Persist user data locally in IndexedDB through Dexie.
- Make AI calls directly from the client with the user's own provider key.
- Keep all expected-value and strategy calculations deterministic in
  `packages/engine`; never delegate math to an LLM.

## Local app foundation (Prompt 5)

- Shared Zod contracts and all local record schemas are in `packages/shared`.
  Entity IDs are UUIDv7; the spec's natural keys (`local`, paytable hashes,
  analysis hashes, and AI provider names) remain natural keys.
- Dexie owns all persistent user data. Zustand subscribes to Dexie changes;
  it is not a second persistence layer. No localStorage, backend, or login.
- Wallet ledger writes and shared-session credit updates are one transaction.
  Ledger entries are append-only. Transfers have two matching entries.
- Session terms are snapshots: machine edits never change an open session.
  Opening/switching/pausing sessions does not spend credits. Legacy `saveHand`
  previews are unfinanced; that action cannot overwrite a real dealt round.
- JSON backups exclude API keys and regenerable analysis caches. Restore is
  explicitly replace-only, validates records/references/ledger balances before
  writing, and atomically replaces the dataset. The UI requires confirmation
  and explains that remembered keys are erased. Do not merge financial ledgers.
- Ledger ids follow the device clock, so never take their order for the order of play: the clock can move back (a ship's
  time zone). `services/ledger-order.ts` finds an order from the entries themselves: each leads from one balance to the
  next, so a path from zero that uses every entry once leads to the wallet's total. Restore and the wallet's activity list
  use it. When balances repeat, several paths fit and nothing saved tells which one happened: restore changes no entry,
  the total is the same for all of them, and the list says its order was worked out (`followsIds`). It can't show that a bet and an equal win are both missing, so when it had to look past the ids, restore also
  checks each session's bets and wins against its own totals. New entries get ids that never go back within a wallet
  (`newIdAfter`); `createdAt` still says what the clock said.
- Export reads its own file back with restore's checks (`readBackup`). If restoring it would be refused, Settings says so,
  offers "Save the file anyway", and doesn't count it as a backup. Tests: `tests/backup-clock.test.ts`.
- `pnpm test` includes shared and local-service tests. `pnpm test:e2e` exercises
  the running dev app; after `pnpm build`, `pnpm test:offline` starts a temporary
  production preview and verifies PWA reload and worker-cache use offline.
  Browser tests use system Chromium when available (provided by Nix here).
- Cached library analyses work offline after first use. Unopened tables need
  one online load. Persistence permission is best-effort, not a backup.
- AI settings/key entry were built in Prompt 8; cruise workflows (Prompt 7b) are in "Cruise rewards tracker" below.

## Free Play and Rapid Drill (Prompt 6)

- Pure dealing, hold grading and payout resolution are exported from
  `packages/engine`. Worker preparation caches all 32 hold EVs for the actual
  configured coins, so submitting a drill does not wait for another analysis.
- Free Play supports 1–5 coins and 1/3/5/10 independent draw lines. Its saved
  hand, draw orders, holds, feedback mode, warnings and settlements survive
  reloads and backups. Rapid Drill has no wallet wager or payout.
- The play service atomically commits bets, payouts, decisions and session
  state through Dexie. Round identity guards repeat/stale actions. A paid
  unfinished hand may be paused but must be completed before session close.
- Hold taps and keys 1–5 show at once and save in the background as toggles of
  the saved hold (`hooks/useHoldTaps.ts`, action `toggleHold`), so a slow save
  can't drop or undo one. They don't set the shared `busy` flag. Draw waits for
  them and passes the hold on screen to `playService.submit`, which refuses to
  play any other. A tap that can't be saved goes back, with the usual retry.
- All decision-table fields are recorded, including original-order masks,
  engine EVs/categories, configured-bet analysis key, timing and prior outcome.
  Extra round/attempt metadata identifies corrections. Decision queries default
  to primary attempts; explicitly request corrections when reviewing them.
- Feedback modes are warn-before-draw, show-after-draw and silent-until-report.
  Closed reports show hands, coin-in, net, errors/rate, the cost of mistakes, largest hit and
  the top three mistakes. Cards and controls support 1–5 and Space/Enter without
  stealing form input, Ctrl+1–9 session switching, or Space/Enter from a focused
  section heading ("Table details"), which they open or close (except under a hold
  warning). On the disabled "Close session" they do nothing.
- `pnpm test:e2e` includes ten-hand multi-line play, keyboard use, corrections,
  full decision audits and mobile drill feedback timing. `pnpm test:offline`
  also reloads a pending production hand and completes it while offline.

## Statistics and mistake intelligence (Prompt 7)

- The Statistics screen filters by exact paytable, coin count, local date range
  and play mode. It shows accuracy, the cost of mistakes as a share of what was bet, return
  estimates, daily trends, sortable confusion pairs and category weaknesses.
- All statistical/EV calculations are pure engine functions. Estimates use a
  14-day half-life, Beta(1,1) posterior error and confidence factor
  `n_eff / (n_eff + 20)`. Counts/accuracy/raw EV totals and daily trends remain
  unweighted. The engine's EV units are configured-bet coins per line, not wallet
  profit; the page divides them by the bet ("Costs and hold values" below).
- Corrections remain reviewable but never inflate primary decision counts.
  Canonical optimal categories partition real-play frequencies with suit
  multiplicities; the original logged categories are not rewritten.
- **Names of holds.** A label is the same with and without extra cards (`LP` is a low pair, and a low pair with a
  kicker), and everything saved is keyed by labels, so labels stay as they are and the *name* says it: `heldName`
  (`table/hold-names.ts`) where the hold is known, "Low pair + kicker", "+ two cards", "Two pair + fifth card".
  The count comes from the label and the mask (`extraCards` in the engine), so old hands are named too; decisions
  save nothing new. Pairs of labels use `pairNames` with `extras`, the counts their mistakes held: "+ extra cards"
  when they varied, "(different cards)" when only labels are left and both sides would read the same. `extras` is
  optional on `dailyAggregates` (archiving deletes the hands) and on Weakness targets; absent means unknown.
- Returns never mix coin counts or tables. The original full-coverage return
  remains unknown until complete category coverage. A separate labeled ESTIMATE
  appears at the named 99%-frequency threshold, imputing unseen frequencies with
  pooled recency-weighted observed loss per decision and displaying the filled
  share. The covered-cost ceiling remains optimistic and is not a confidence bound.
- Library baselines reuse verified analyses. Short-coin baselines are computed
  exactly in the worker without inducing new charts, and work offline.
- "Train this" uses an existing matching machine and saves a category-focused,
  no-wager Rapid Drill. Focus survives reloads/backups and applies to every deal.
  This is not the future adaptive/FSRS training mix from Prompt 11.
- IndexedDB version 2 adds decision lookup indexes without deleting data.
  New session fields have defaults for older backups. Browser tests cover
  populated/empty reports, sorting, date/mode/coin filters, targeted training,
  worker failures, responsive layouts and offline report/training recovery.

## Cleanup after Prompts 5–7

- Trend buckets and date filters use the UI's explicit IANA timezone, including
  23/25-hour DST days. Chart coordinates represent local calendar dates.
- Confusion rows default to genuine mistakes. The zero-loss/equivalent-hold
  toggle shows correct alternatives without counting label differences as errors.
- Session credits are whole credits plus a separate exact-cent dollar remainder.
  Wallets, bets, payouts and affordability checks still use integer cents.
  Version 3 migrates existing display values; restore normalizes legacy backups.
- Session details show wallet names or "Deleted wallet". Enter/Space cannot
  confirm a visible hold-review warning, even when its action button is focused.
  Click an action explicitly, or change the hold to clear the warning.
- On startup, a background worker rolls raw decisions older than 90 days into
  dailyAggregates. Aggregate writes and raw deletion share one transaction;
  failures retain raw data and surface a nonblocking message. Raw card-level
  history older than 90 days is removed after its statistics are preserved.
- Aggregates retain local day/timezone, paytable, coins, variant, mode, analysis
  key, canonical optimal/chosen labels, primary/error/loss totals, correction
  counts and recency-weight inputs anchored to the named date. The half-life
  remains 14 days. Reports read raw/archived history in one consistent snapshot.
- Archived buckets retain their original calendar timezone. Exact partial-day
  filters cutting through a bucket are rejected rather than approximated.
  Pending warned rounds retain their original grade so they can still settle.
- Backups include and validate aggregates, and their decision counters include
  archived history. A gentle global backup reminder appears after about 500
  decisions since export, rather than only inside Settings.

## Interface polish (docs/08-UI-POLISH-PLAN.md)

The interface plan and its confirmed decisions live in `docs/08-UI-POLISH-PLAN.md`.
Work happens in phases; each phase keeps `pnpm build` (the Static Deployment) green.

Phase 1 (done):
- No native browser dialogs. Use `useConfirm()` from `src/components/ConfirmDialog.tsx`
  (`if (!await confirm({ title, body, confirmLabel, tone })) return;`). Danger dialogs
  focus Cancel first; restore also requires a checkbox acknowledgement.
- Notices are toasts (`toast.success/info/error` from `src/components/Toasts.tsx`).
  Success/info auto-dismiss; errors persist until dismissed; errors raised while a
  dialog is open stay inside that dialog. Don't add a notice for something the screen
  already shows.
- Felt themes are CSS tokens (`--felt-*`) selected by `data-felt` on a table/cabinet and
  `data-room-felt` on the app shell. An open session follows its machine's current felt
  (`feltFor` in `src/components/Felt.tsx`); felt is appearance, not frozen session terms.
- Cards use `--suit-red` / `--suit-black`. Final-hand cards stay full opacity.
- Copy: say "practice credits / not real money" only on the welcome card, the New wallet
  dialog and the footer. Use `familyName`, `handRankName` and `plural` from `UiHelpers`
  rather than raw ids.
- e2e: the statistics test resolves workspace source paths from the test file, so it runs
  outside `/home/runner/workspace`. Several e2e tests import `/src/...` modules into the
  page; if files were edited while `pnpm dev` was running, restart the dev server before
  `pnpm test:e2e`, or hot-reloaded module copies can make those checks fail spuriously.

Phase 2 (done):
- Styles live in `apps/web/src/styles/`, imported in cascade order from `main.tsx`:
  `tailwind` (preflight only) → `fonts` → `tokens` → `base` → `layout` → `components` →
  page files (`machines`, `wallets`, `settings`, `session`, `stats`). Use tokens from
  `tokens.css` (`--ink`, `--muted`, `--space-*`, `--radius-*`, `--felt-*`, …) rather than
  new hex values. Avoid broad descendant selectors such as `.panel span`; they restyle
  nested components (use `> span`).
- Fonts are self-hosted (`@fontsource-variable/inter`, `@fontsource-variable/bricolage-grotesque`,
  Latin subset only, declared in `styles/fonts.css`) and precached by the service worker
  (`globPatterns` includes `woff2`). Inter for UI and numbers (tabular figures are on by
  default); Bricolage Grotesque for page titles, machine names, empty states and dialogs.
- UI primitives are in `src/components/ui/`: `Button` (variants, icon, loading),
  `IconButton`, `Segmented`, `SwatchPicker`, `Disclosure`, `Badge`, `Tooltip`, `CoinAmount`,
  `BetShare`.
  Icons are inline SVG in `src/components/Icons.tsx`. Prefer these over raw markup.
- **Machine amounts** (pay table, bets, wins, credits, wallets) are in credits, each with its dollar value: use
  `<CoinAmount amount denominationCents />` or `formatCoins()`. Sub-cent values read "<$0.01".
- **Costs and hold values** are a percentage of the bet, dollars beside when one denomination is known: "Cost 14.7% of
  your bet ($0.73)". Use `<BetShare credits coins denominationCents lines />` or `betShare()`, with the coins per line of
  that hand (`state.handCoins`, the decision's or report's `coins`), never the machine's default. From 1,000% it reads
  "19.4 × your bet"; a real cost never reads 0% ("<0.1%"). Holds listed or
  compared keep one unit for their values and parts (`rankedShares`, `comparedUnit`); the gap between two holds never takes
  it, and reads as the verdict does (plain `betShare`). Saved records and the engine keep credits. A session's share
  is of what was bet on its graded hands (`table/SessionCost.tsx`), or dollars alone when that isn't known. See
  `docs/22-BETTER-TEACHING.md`.
- `App.tsx` only composes the app. Dialogs (`src/dialogs/`) own their form and inline error
  state; actions go through `useActionRunner().run(action, { success, onError })`, which
  shares one busy flag. Other logic lives in `src/hooks/` (`useSessionActions`, `useBackup`,
  `useTableAnalysis`, `useWalletLedger`, `useRoute`).
- Screenshot regression: `pnpm test:visual` (dev server running) replays a seeded tour and
  compares against `apps/web/e2e/__screenshots__/`. Baselines depend on the browser build;
  on a new machine run `pnpm test:visual --update-snapshots` once, review the images, and
  commit them. Update baselines whenever a visual change is intended.

Phase 3 (done) — the session table:
- The table lives in `apps/web/src/table/`: `CardFace`/`CardBack` (original SVG card art, colored by
  `--suit-*` tokens, memoized; machine-style faces: a big rank top-left with a small suit under it and one large
  suit for every rank, no pips or court figures, so hands read at a glance), `PlayingCard` (hold toggle; keeps the accessible names tests rely on),
  `PayTable` (library pay table with the bet column lit and winning rows highlighted; phones show only the current bet's column, with no column tint and the header row clipped out of sight but kept for screen readers, so each pay is still labelled "N coins"), `LineRows`
  (lines 2…N of multi-line play), `CreditMeter` (bet / win / credits, or drill progress),
  `Feedback` (three grade levels) and `TableSettings` (gear popover: feedback timing, deal speed, the winning-deal light).
- After a draw that pays nothing, the table says so: "No win · −N" in the top line (what the hand cost), the hand
  faded and grayed, and the credit meter's Win reading "0 · No win" (never the "—" of a hand not yet played).
- **Nothing over the cards after a draw.** The result shows once, in the table's top line, in place of the hand
  number until the next deal (`.hand-result`, `role="status"`): "Full House · +40 ($40.00)", "No win · −5
  ($1.25)", or "Win · +N" with several lines; with the lit pay-table row and the WIN meter. (The banner that used to
  flash over the cards was removed as a duplicate.) Only the Optimal stamp still shows over the cards. On phones
  the "Free Play" tag (also in the session header) hides while a result shows, and when room runs short the dollars
  drop out before the hand name is shortened.
- **A winning deal lights its pay table row** (`PayTable` `dealt`, `tr.is-dealt`): when the dealt hand already pays
  (`evaluateHand` on the dealt cards), its row is lit softer than a paid win until the draw, as on most machines.
  No cards are held for you. A machine setting, on by default (`highlightDealtWin` on the machine and the session's
  `machineSnapshot`): a checkbox in the machine's Edit sheet, and in ⚙ Table settings under "Pay table", which saves
  it on the session's copy and on the machine (session action `highlightDealtWin`).
- **A closed session is a report, not the last hand** (`table/SessionReport.tsx`). Once closed, the report takes
  the table's place (no pay table, last hand, feedback or credit meter) and the "This session" side panel hides,
  since the report carries its figures. It leads with one line: hands · misses (error rate) · cost of mistakes · net (Free
  Play). A training plan's or focused drill's note sits inside the report; Free Play adds coin-in and biggest hit.
  "Hands you missed" lists the session's first answers that cost something, costliest first (dollars = the cost on
  every line, matching the session's), each with your hold and the best hold as cards and an analyzer link: the
  5 costliest, then "Show all". Corrections after a warning aren't extra misses. Misses older than the 90-day
  raw-decision retention aren't listed (the figures still count them). "Most repeated mistakes" shows only
  mistakes made more than once. "What's next": a focused Rapid Drill on the best hold whose misses cost the most in
  all (`drillLabel`), then "Play this machine again" (Free Play / Rapid Drill), "Back to Train" (training plans)
  or "Back to Cruise" (pace sessions), and "Back to machines". Past sessions' "View report" opens the same page.
- Deal is gold and square-cornered; Draw and Check answer (a hand in progress) use the blue, pill-shaped `draw`
  button variant, so it's clear at a glance whether a hand is finished.
- `winningMask()` in `table/cards.ts` decides which cards light up for a win. It is display-only and
  unit-tested; payouts always come from the engine.
- Feedback (`table/Feedback.tsx` + `table/HoldOptions.tsx`), one compact panel in three states:
  - a miss: "A different hold was stronger", then "Yours: 3rd best of 32 holds", the best hold and the
    cost (all lines on a multi-line machine), open;
  - optimal: a brief "Optimal" stamp and one line, closed behind "Compare holds";
  - warn-before-draw: the best hold outlined on the table, "Use best hold" / "Draw anyway" on top, open.
  After a miss, `ChartRule` adds the player's chart's rule (`readChart` in the engine, worded by `table/chart-rule.ts`; 5-coin
  hands only; docs/22, section 3). Its charts are read on the page while the hand is played (`table/ready-charts.ts`), never
  through the engine worker: a built-in table's from its own `<key>.charts.json` (written by `pnpm precompute` with the full
  analysis, compared with it by `pnpm precompute:check`, and precached), a custom table's from its saved `analyses` row. Nothing is
  computed or saved for it, and it shows in the same frame as the verdict. In a review it stays below the two buttons, so it
  can't move them.
  Open, it shows the dealt hand marked against the best hold (raised gold = best hold keeps it; red =
  your hold differed on it; faded = neither keeps it) and the top five holds ranked, with your own hold
  below "⋯" when lower. One row is open at a time (yours after a miss, the runner-up after an optimal
  hold): summary sentence, value bars, the five biggest differences as chips, or the full chances table
  once "Full breakdown" is chosen (remembered in `prefs.fullBreakdown`). On phones the chances table moves "1 in"
  into its headers so it fits down to 320px (`why.spec.ts` checks nothing in the open row overflows). Short hold names come from
  `table/hold-names.ts`. Keep the `h3` texts "Optimal hold" and "A different hold was stronger": e2e
  tests use them.
- Deal/draw animations: cards are keyed by hand id, position and card, so only new cards animate.
  Timing comes from the machine's speed (`data-speed` on `.play-table`); reduced motion disables it.
- Feedback-timing buttons are inside the "Table settings" popover; tests open it first.

Phase 4 (done) — the Machines floor:
- First run (no wallets) shows a welcome card: pick a starting bankroll and a "Bankroll" wallet is
  created. With a wallet but no machines, three starter machines can be added in one click.
- Each machine is a `MachineCabinet` (`src/machines/`) tinted by its felt. Its screen shows the
  computed max-bet return read from `/analyses/manifest.json` (`useLibraryReturns`); nothing is
  shown if the manifest is unavailable. The last tile is always "+ New machine".
- Play/Drill are one click (`playMachine` in `App.tsx`): continue the machine's open session in that
  mode, or start one with its default wallet. The wallet dialog (`StartSessionDialog`) opens only if
  that wallet is gone or cannot cover one bet, or from "Play with another wallet…" in the ⋯ menu.
- The ⋯ menu (`MenuButton`, WAI-ARIA menu pattern) holds Edit, Duplicate, Play with another wallet
  and Delete. Tests open it by its label "More actions for <machine name>".
  The list opens above its button; inside a scrolling box (the casino sessions table) it is placed on the screen
  instead, below the button if it fits, so the box can't cut it off. Opening it scrolls the button into view first; scrolling
  the button away closes it.
- The machine editor is a sheet with a live cabinet preview. Choices are radio chips
  (`ChoiceChips`): Game, Pay table, Denomination (plus the "Denomination in dollars" field), Coins per
  hand, Lines, Table felt and Table speed. Name is optional; a blank name becomes e.g.
  "9/6 Jacks or Better · 25¢ · 3-play". The submit button reads "Add machine" / "Save changes".
- Felts: felt, midnight, classic, royal, ocean, onyx (shared schema enum; older data stays valid).
- The header shows the total bankroll across wallets and links to the Wallets page.

Phase 5 (done) — custom pay tables:
- Players enter pay tables by hand from Settings → "New pay table", or from the machine editor's
  "Enter a pay table…" (the sheet swaps to the editor and selects the saved table).
- `src/paytables/model.ts` is the pure, unit-tested core: start from a library table, shorthand
  (`9/6`, `10/7/5`, a full top-to-bottom list, deuces `200/25/15/9/5/3/2/2/1`), pasted text (one
  hand per line, 1 or 5 numbers; unknown lines are reported, never guessed), checks (errors block
  saving; warnings flag likely typos using orderings valid in every game), and `finalize()`, which
  adds the zero "nothing" row and hashes the content into the table id.
- A table's id is its content hash, so saving pays that match a built-in table uses that table, and
  saving the same pays twice returns the first copy (`paytableService.saveCustom`).
- Custom tables live in Dexie (`source: "manual"`), are loaded into the app store, and are found with
  `findPaytable()` / `useAllPaytables()` from `src/paytables/catalog.ts`. Use those instead of
  `PAY_TABLE_LIBRARY` wherever a table's name, game or pays is shown.
- The editor's live return comes from the worker's `previewGame` (max bet, about 2–3 s, not cached).
  The figures are saved on the record (`computed`), so lists and cabinets can show the return.
  The first full analysis of a custom table (for "Optional table analysis") is computed by the
  worker in about 15–20 s and then cached in `analyses`.
- A custom table cannot be deleted while a machine or an open session uses it; past sessions,
  statistics and backups keep referencing it (it is soft-deleted).

Phase 6 (done) — statistics in dollars, deck colors, charts, icons:
- Statistics accept an optional `denominationCents` filter. Reports also return `denominations`
  (in scope) and `undenominatedArchived` (archived decisions with no recorded denomination).
  The page shows dollars beside costs when the scope has one known denomination, always labelled "per line"
  (archived decisions don't record their lines, so an all-lines total can't be exact),
  and otherwise explains why there is only a percentage of the bet.
- Daily aggregates now record `denominationCents` (also appended to `bucketKey`). Buckets archived
  earlier have neither; they stay valid, count in totals, and are excluded from a denomination view.
  No Dexie version bump was needed (no new index).
- Deck colors are a profile preference (`prefs.deckColors`, "two" | "four"), set in Settings and
  applied with `data-deck` on the app shell; suit colors come from `--suit-*` tokens.
- Chart colors come from `--chart-*` tokens in `tokens.css` (read at render time).
- App icons: `public/icon.svg` plus PNGs (192, 512, maskable 512, apple-touch 180) listed in the
  PWA manifest. Sources are in `apps/web/assets-src/`; regenerate with
  `node scripts/render-icons.cjs` from `apps/web` (needs the Playwright Chromium).


## Interface round 2 (docs/09-UI-ROUND-2-PLAN.md)

R4 — table analysis without the full download:
- "Optional table analysis" calls the worker's `tableSummary(paytableId, coins)`. It returns, in order:
  figures saved on the pay table record (`computed` for max bet, `summaries["1".."5"]` for other bets),
  the manifest entry for a built-in table at max bet, or an exact local `analyzeGame` at that bet, which
  is then saved in `summaries` via `paytableService.saveSummary` (it re-reads the record in a transaction, so a
  rename, delete or restore made during the computation is never undone). The 10 MB per-hand analysis is no longer loaded for this panel.
- Worker downloads use `fetchWithRetry` (3 tries); if a built-in analysis file still can't be fetched,
  `loadAnalysis` computes it on the device instead.
- Shortly after a table opens, `warmOffline(paytableId)` downloads (without parsing) that built-in
  table's analysis file so the service worker keeps it for offline statistics and drills.

R1 — machines and deal speed:
- The "+ New machine" tile is the only add control. Its sheet opens on "Popular machines"
  (`STARTER_MACHINES` in `machines/machine-info.ts`, 7 entries) with "Add" (one click) and "Customize"
  per machine, plus "Build your own" (tests click `/^Build your own/` to reach the editor).
- Deal speed is a profile preference (`prefs.dealSpeed`), set in the table's settings popover and
  applied with `data-speed` on the table. The machine's old speed field is ignored by the UI.

R2 — changing the bet at the table:
- Session state has `betCoins` (bet for the next deal; null = machine default) and `handCoins` (bet of
  the hand in play). The `bet` session action changes `betCoins` and is refused while a hand is held.
  Deal charges `betCoins ?? config.coins`; draw, grading and decisions use `handCoins`. Decisions record
  their coins, so statistics keep bets apart. Use `currentBet(session)` from `table/BetControls.tsx`.
- Bet controls sit under Deal/Draw (1–5 chips, Bet Max); keys `b` cycles the bet, `m` bets max and deals.
- A focused drill (started from "Train this") keeps the machine's bet: its training key was found at that bet.
  `betForNextDeal()` in `services/bet.ts` is the one rule for the next deal's coins; the bet action refuses changes.

R3 — why one hold beats another:
- `table/hold-breakdown.ts` (pure, unit-tested) rebuilds each hold's EV from the engine's per-hold
  `rankCounts`/`rankDist` × the value vector (a "win" is a final hand paying more than zero), compares two holds row by row, picks the deciding hands,
  and writes a plain summary sentence. At the table, `table/HoldOptions.tsx` shows it in each open row
  of the ranked holds; the analyzer uses `HoldComparisonPanel` in `table/HoldComparison.tsx` (summary,
  value bars, a per-hand table stacked on phones).
- The future AI coach (roadmap) should explain these same rows in words, never compute its own numbers.

## Hand Analyzer (docs/10-HAND-ANALYZER-PLAN.md)

- Route `#/analyze` (`pages/AnalyzePage.tsx`, pieces in `src/analyzer/`). The address carries the state:
  `#/analyze?hand=AsAc8d8h3c&table=<paytableId>&bet=5&held=15` (`encodeAnalyzerQuery`/`decodeAnalyzerQuery`).
  `useRoute()` now returns `search` and `replaceSearch` (updates the address without a history entry).
- Typed hands: `readHandText()` accepts `As Ks Qd 7c 2h`, `AsKs…`, `T`/`10`, suit symbols, commas; partial input is
  fine; errors name the problem. The deck picker is a 4 × 13 grid (arrow keys) on larger screens and rank-then-suit
  on phones (`analyzer/CardPicker.tsx`). Card names come from `cardName()` ("A of spades").
- Targets (`analyzer/targets.ts`): your machines (their bet and denomination, so dollars show) and every pay table.
  Defaults: the address's table, else the open session's machine, else the most recent one, else 9/6 Jacks.
  `resolveTarget()` reports `missing` when a link or recent hand names a table this device doesn't have; the page then
  shows a notice naming the table it shows instead (never a silent switch). Choosing a table clears it.
- Only valid input is analyzed: `complete` requires five cards, the parser's own `complete` flag (an unfinished
  sixth card such as `… 3c K` is not complete) and no parser error, so extra cards or a typo never produce results,
  an address or a recent hand. The analysis effect is keyed on `analysisKey` and the address effect depends on
  `complete`, so both follow validity changes even when the first five cards stay the same.
- Changing what was held (`changeHeld`) clears a hold picked from the list, so the Why? panel compares the new hold.
- Ranked holds: `rankHolds()` (ties = "best", close call when the runner-up is within 1% of the bet).
  Selecting a hold opens the shared `HoldComparisonPanel` (the session drawer uses the same panel via `HoldComparison`).
  An analysis is shown only for exactly the current cards, table and bet (`computed.key`), never a stale one.
- Strategy chart: worker `strategyCitation(cards, paytableId, tier)` uses the engine's `strategyChoice()` (which line of
  the chart picks the hold; `selectStrategyHold` is now a wrapper). The chart is the player's
  (see Adaptive training, round B). A line is shown only for the hand, table and chart it was found for.
  Charts are max-bet only. Custom tables: `hasStrategyCharts()` is false until built (button, ~20 s once).
  A line that lists several holds is cited by the one this hand has (`citedLineText`), with the whole line in small print;
  the AI gets only that hold. `readyCharts()` returns a table's charts or null and never computes them (the print panel).
  Under the line, "What the terms mean" explains the terms it uses (round B).
- Other tables: worker `analyzeAcross(cards, targets)` (your machines + the seven popular tables, deduplicated by table
  and bet, excluding the selected one). It uses the direct solver (`analyzeHand`, ~10 ms per table) rather than the
  fast solver, whose per-family subset tables cost ~0.5 s each and are cleared on family switches.
- Recent hands: `profile.prefs.recentHands` (last 20, newest first, the same cards/table/bet listed once), via
  `preferencesService.addRecentHand` / `clearRecentHands`. Included in backups.
- "Open in analyzer" link in the details drawer after any hand (passes the hand, table, hand's bet and what was held).

## AI coach (docs/11-AI-COACH-PLAN.md)

- Bring-your-own-key, browser-only. Code in `apps/web/src/ai/`. Both official SDKs (`@anthropic-ai/sdk` 1.14.0,
  `openai` 7.64.0) are called from the browser with `dangerouslyAllowBrowser: true` and load lazily (separate chunks,
  excluded from the PWA precache via `globIgnores`). Anthropic SDK 1.x sends the key as `Authorization: Bearer` with
  API version 2026-10-21; e2e mocks accept that.
- Models and prices: `ai/models.ts`. Tiers Light / Medium / Heavy = `claude-haiku-5-5` / `claude-sonnet-5-5` /
  `claude-opus-5-5` and `gpt-6-luna` / `gpt-6.2-sol` / `gpt-6.2-astra`. Prices are list prices (checked 2026-11-25)
  used only for estimates; update them there.
- Structured output uses Zod 4 schemas (`import * as z from "zod/v4"`; Zod 3.25 ships it) — the SDK helpers
  (`betaZodOutputFormat`, `zodTextFormat`) need v4 types. Anthropic calls use `client.beta.messages.parse` with
  `output_config.effort: "medium"` and server-side refusal fallback (`fallbacks: "default"`), except Haiku (no fallback).
- `ai/store.ts`: keys in memory by default; `rememberKeys` writes them to the `aiKeys` table (never in backups).
  `usageService` logs every call that used tokens to `aiUsage` with an estimated cost.
- `ai/router.ts` `runTask`: provider + tier → model, Zod-checked reply, one retry on a malformed reply or a failed
  `check` (with the problem in the prompt), fallback to the other provider only when enabled, its key exists and the
  failure is provider-specific (never on a bad key). `setProviderFactory` swaps in fakes for tests.
- Explain: `ai/explain-facts.ts` builds the facts from the engine's comparison and checks every number in the reply
  against them (`checkNumbers`); `ai/explain.ts` runs it, saves to `aiExplanations` (Dexie v4; not in backups) keyed by
  prompt version, provider, tier and comparison. `ExplainPanel` sits in every Why? panel (`HoldComparisonPanel` with a
  `context` prop): tier chips with estimated cost, the actual cost after, saved explanations shown free (even with no key).
- Settings → AI (`ai/AiSettingsPanel.tsx`, link `#/settings?section=ai`): keys, free Test connection (model list),
  remember toggle with the unencrypted warning, default provider and tier, fallback, and this month's usage by model.
- Production builds add a Content-Security-Policy meta tag (`vite.config.ts`): scripts from the site only; network to
  the site, `api.anthropic.com` and `api.openai.com`. Add a host there if a new provider is ever added.
- Tests never call real APIs: unit tests use fake providers; `e2e/ai.spec.ts` intercepts both APIs with `page.route`.
- Review rules (PR #4):
  - `aiService` key/settings operations run one at a time (`serial`), so a slow load can't restore a forgotten key.
  - Providers call `create` (not `parse`), record usage, then validate with `parseReply`: a paid malformed reply keeps
    its usage row and gets the router's retry. Both take an optional `fetch` for tests.
  - `costFor(returned, …, requested)`: dated IDs match their base model; an unknown returned model is priced as the
    requested one, never $0.
  - `checkNumbers` also checks number words ("ninety-nine percent"; counts 0–5 allowed as words unless a percentage)
    and rejects ratio claims ("twice", "half", "three times as"). Facts give pays as `paysCreditsAtThisBet`; worth, value and
    difference are percentages of the bet, and `checkUnits` refuses a figure in another unit (credits, coins, money, "× your
    bet", or a count as a percentage) or one said to be what it isn't: the bet, the denomination, a hand's pay or an accuracy
    given as a cost or a worth, a worth given as a cost, or one hand's cost without naming the hand. It reads
    wording, so it is a guard and no proof. `figureProblem` is both checks; Explain and the coach share it.
  - Saved explanations are keyed by the model that actually answered and by the chart whose line was given, or "none"
    (`v2|provider|model|comparison|chart`).
    Version 1 texts were written in credits; the key no longer finds them.
  - `ExplainPanel` tags lookups and replies with the comparison+model they were for and shows them only while that is
    still on screen.

## Photo capture (docs/12-PHOTO-CAPTURE-PLAN.md)

- Code in `apps/web/src/photo/`. **The AI only transcribes; the app interprets.** `paytable-photo.ts`: the model returns
  printed labels, five coin columns (null where unseen) and a confidence per row; `readPaytable` maps labels with the pay
  table model's synonyms (`matchAnyRank`, `matchRank`), detects the game from which hands are listed (aces-with-kicker →
  DDB, aces/2–4/5–K → Bonus or Double Bonus by the aces pay, quads 50+ → BPD, deuces hands → Deuces Wild; the model's
  guess only breaks ties), fills missing columns, and lists unknown labels for the player. `photoChecks` adds missing
  hands, non-linear columns and an unusual royal to the editor's checks.
- `hand-photo.ts`: five cards (rank, suit, confidence) + HELD flags + whether a pay table is visible; `handProblem`
  triggers the router's one retry when the cards aren't five different real cards.
- `image.ts`: photos are scaled to ≤ 1,600 px and re-encoded as JPEG on the device (drops EXIF/location); SHA-256
  fingerprint; `imageTokens` estimates per provider.
  - **HEIC/HEIF** (iPhone photos): Chrome, Edge and Firefox can't decode them; only Safari can. When the browser can't
    open a file that `isHeif` recognizes by its signature (the `ftyp` brands, whatever its name or type; Windows gives
    HEIC no type), it is decoded with `heic-to/csp` (libheif, **LGPL-3.0**). The decoder is lazy-loaded as its own 3 MB
    chunk, kept out of the offline precache since photos are read online, and it needs no extra CSP: plain JS in a
    `blob:` worker.
  - The file input also accepts `.heic,.heif`, so Windows pickers show them.
  - **LGPL obligations are shipped with the site**, in `apps/web/public/licenses/` (copied to `dist/licenses/`):
    - `THIRD-PARTY-NOTICES.txt`: the libraries, versions, copyrights, how the app uses them, the build, and how to
      replace the decoder file;
    - `LGPL-3.0.txt` and `GPL-3.0.txt`: verbatim from libheif's COPYING;
    - `source/`: the corresponding source archives (heic-to 1.6.7 npm package, libheif 1.23.7, libde265 1.0.16) and
      their `SHA256SUMS`.

    Settings → "Open-source licenses" and a line in the photo reader link to them. The service worker never answers
    `/licenses/` with the app (`navigateFallbackDenylist`). **When upgrading heic-to, replace the notice and source
    archives:** `tests/licenses.test.ts` fails until the versions and checksums match. The production check is in
    `e2e/pwa.spec.ts`.
  - Photos are never stored: `photo-service.ts` caches only the reading
  in `uploads` (fingerprint + model, 90 days), so the same photo read again with the same model is free.
- Vision goes through the same router and providers: `TextRequest.image` (Anthropic image block; OpenAI `input_image`
  data URL). Photos default to the Medium tier (`aiSettings.visionTier`, Dexie v5 sets existing rows to medium).
- UI: `PhotoReader` (camera/file/paste → preview → tier chips with estimates → Read photo), `PayTablePhotoFlow` (read →
  `PayTableEditor` with its `photo` prop: doubtful rows marked "Check", unknown rows to assign, the photo alongside,
  "Looks like …"/"Closest built-in …" → save → `PhotoTableSummary`: return, rank among built-in tables of the game, and
  `strategyDifference` from the worker = share of all deals where the best hold differs from the closest built-in
  table, with examples). Entry points: Settings → Your pay tables → From a photo; machine editor (From a photo…, and
  the "Photograph a pay table" card); Analyzer → From a photo (hand), which offers a second read of a visible pay table.
- Explanations include the player's chart's line (`chart` in the facts) when charts are already available at max bet.
  The saved explanation records that chart and is shown only while it's the player's chart; one given no line suits any.
  Rows without `chart` were saved when it was always Expert's.
- Review rules (PR #5):
  - `PhotoReader` owns the preview images it prepares (blob URLs are revoked when replaced or when it closes) until it
    hands one over in `onRead`; a caller returns `false` to decline a reading and leave the image with the reader.
    `initialImage` stays the caller's. A read that completes after the reader closed or its photo changed is dropped.
  - Choosing or pasting a photo invalidates any read in flight immediately; each preparation has its own ticket and only
    the newest is shown (an older one that finishes later is revoked). Read photo is disabled while preparing.
  - Label normalization also drops "any" ("Four Aces with any 2, 3, 4" → the kicker hand).
  - Strategy comparison (`worker/strategy-difference.ts`) counts a deal as changed only when no hold is optimal under
    both tables; deals with a tie on either side are re-solved exactly (stored analyses keep only two holds).
- `pnpm --filter @perfect-draw/web vision-eval <folder> [--provider anthropic|openai] [--tier …]`: scores real photos
  against `<name>.json` answers (`{ "slug": … }` or `{ "familyId", "pays" }`); needs a real key in the environment and
  spends real money. Tests never call real APIs (`e2e/photo.spec.ts` renders images and intercepts the API).

## Cruise rewards tracker (docs/13-CRUISE-TRACKER-PLAN.md)

- Route `#/cruise` (`pages/CruisePage.tsx`). Code in `apps/web/src/cruise/`: `economics.ts` (all arithmetic, pure and
  unit-tested), `useCruise.ts` (live query, expected returns, practice pace), `CruiseDialogs.tsx`, `Planner.tsx`.
  Services in `services/cruise.ts`; luck band simulation in `worker/risk.ts` (`EngineAPI.riskBand`).
- **Only readings are stored** (cash in/out, points before/after, hands, free play, timestamped time segments);
  coin-in, points earned and costs are derived on every read, so editing a program's rules recalculates history.
  `casinoSessions.coinInCents` holds only an estimate (source "estimate"): all play (hours × pace × bet), fixed at
  cash-out; free play is taken off on read when the program says it earns nothing. A correction that leaves a session
  without readings or hands works an estimate out (`estimateFor`, the same rule as the dialog's preview).
- Owner's rules (Club Royale, seeded once by `initializeDatabase`, editable): $15 of coin-in per point; rounding
  `carryover` = a running coin-in total across all of the program's sessions in time order, a point at each full $15;
  free play earns nothing. Coin-in source priority: points Δ × $/point ("within $15"), else hands × bet − free play,
  else active hours × pace × bet. Net = cash out − cash in (free play wins are in the cash out).
- Theoretical cost = coin-in × (1 − effective return). `expectedReturn` (in `useCruise.ts`) gives a `basis`:
  "measured" = Statistics' real-play-weighted return (every kind of deal practiced); "estimated" = its 99%-coverage
  estimate, shown with the imputed share; otherwise "optimal" with the reason (fewer than 200 decisions at that table
  and bet, or too little coverage). The drill-weighted ("as drilled") figure is never used for real play. Results are
  cached per practice version (`practiceOn`: counts, latest change, newest id), and `useExpectedReturns` follows those
  versions with a live query, so new practice, archiving or deleted history is picked up without a reload.
- Coin-in on games without a pay table adds no theoretical cost and is left out of the theoretical cost per point.
  Per-hour rates need 10 minutes of play. Cost per point after rewards uses the signed net (winnings count); return
  on losses is shown only when there was a loss.
- Planner inputs show the trip's current figures (target, points so far, hours left, pace, game, bet) until changed;
  changed inputs stay until "Back to the trip's figures" or switching trips.
- Timer: one live session at a time; segments `{ start, end?, pauseReason? }` (pause reasons drink, break, hand pay
  with amount → `jackpots`, machine fault, other). It survives reloads because nothing ticks in storage.
- Cash-out is one write (`casinoService.close`): total cash in and both point readings as entered, all or nothing, so a
  retry can't add cash twice. `null` points = not read (clears a mid-session reading); left out = as last read. What is
  saved is what the preview shows. The dialog follows the current record: fields not typed in update when another tab
  changes the session, with a notice, and `close`/`edit` refuse readings based on an older copy (`seenAt`). A save within
  a second of the notice is refused too: that tap was on its way before it could be read. One point reading alone counts
  for nothing (hands, else the estimate), at cash-out and in a correction.
- `Modal` brings its error into view each time it's set or the form is submitted again, without moving focus.
- Planner = the spec's formulas exactly (`plan`); hours left = planned hours of later days + what's left of today.
  Pace: casino sessions with points/hands (≥ 30 min), else Free Play (`practicePace`, gaps > 60 s are breaks, ≥ 20
  intervals), else 600. Luck band: rare big pays (pay ≥ 20× and < 50 expected) drawn as Poisson counts, the rest
  normal; ≤ 2,000 hands simulated hand by hand; 4,000 trials, seeded. Distribution = `rankProbs` from the manifest
  (library at 5 coins) or computed once and saved in `paytables.summaries[coins].rankProbs`.
- Dexie v6: `casinoSessions` indexed by `startedAt`; the placeholder rounding `trip_floor` becomes `carryover`.
  Backups already included the four tables; Settings notes that a backup now holds financial history.
- Tests: `tests/cruise-economics.test.ts` (incl. the §4 worked example), `tests/risk.test.ts` (matches the spec's
  ±$950 / ±$1,900 example), `tests/cruise-services.test.ts`, `e2e/cruise.spec.ts` (clock-driven timer through a pause
  and a reload, cash-out from point readings, a refused, double-tapped or two-tab cash-out, session menus on every row,
  planner example, rewards, CSV, program change).

## Casino-Pace Mode (docs/14-CASINO-PACE-PLAN.md)

- A pace session is a Free Play session with `sessions.pace = { targetHandsPerHour, accuracyPct, tripId? }` (null on
  ordinary sessions; `sessionStartSchema` takes `pace` and `feedbackMode`, and refuses pace on a drill). Dealing,
  betting, statistics and practice pace are unchanged; `sessionModeName` shows it as "Casino pace".
- Started from the Cruise page ("Train your pace", `cruise/PaceTraining.tsx`) on one of your machines with its
  default wallet. Target defaults to the trip's needed pace (`neededPace`: points still needed × $/point ÷ the
  machine's bet ÷ casino hours left), else your best accurate pace, else your pace. Accuracy bar choices 99.5 / 99.8 /
  99.9 (default) / 99.95% EV kept; feedback quiet (`silent_report`, default), after each draw, or before the draw. The
  bar and feedback start from your last pace session.
- Arithmetic in `cruise/pace.ts`: a hand's pace = time since the previous hand in the session (gaps over 60 s aren't a
  pace); EV kept = Σ chosen EV ÷ Σ best EV; mistakes' cost = EV lost ÷ money bet (coins × lines ×
  denomination, so it agrees with the session's cost of mistakes), as % of your bets, and × $/point.
  `paceBands` groups Free Play hands into under 500 / 500–700 / 700–900 / 900–1,100 / 1,100+ hands/hr;
  `bestPace` = the fastest band with ≥ 50 hands that keeps the bar. Archived decisions have no timing, so the bands
  cover the raw-decision window.
- `freePlayDecisions` (services/cruise.ts) scans decisions newest first, keeping only first decisions (no corrections)
  from Free Play sessions until it has 5,000, so drill history can't crowd them out. Sessions still open with quiet
  feedback (`silent_report`) are left out until they close, with a note of how many hands that holds back, so their
  accuracy isn't revealed on the Cruise page either (PR #8 review).
- Session room: `PaceMeter` (last-20-hands pace vs target, session pace; accuracy hidden until close with quiet
  feedback) and `PaceChip` on the table's top line. Cruise page: `PacePanel` (bands, EV kept, cost, hours to the
  trip's target, best pace, the speed/cost sentence); the planner offers "Use your best accurate pace".
- Tests: `tests/pace.test.ts`, the pace-session case in `tests/services.test.ts`, `e2e/pace.spec.ts`.

## Adaptive training, round A (docs/15-ADAPTIVE-TRAINING-PLAN.md)

- Route `#/train` (`pages/TrainPage.tsx`): machine picker (its game and pay table), "Review or Weakness Trainer?",
  Today's review, Weakness Trainer, Close Calls (slider 1–50% of the bet, default 10%; saved as credits per coin, 0.01–0.50), and your cards.
  Round B adds the Strategy Ladder and Pay Table Switcher (see below). **Today's review and the Weakness Trainer were
  reworked later: see "Today's review and the Weakness Trainer" below; the review and mix notes here are the
  original design.**
- Cards = `categoryMastery` rows, one per (family, best-hold category). `services/play.ts` updates the card of every
  first decision inside the decision's transaction (`recordAnswer`): Beta(1,1) counts, EV lost per coin, and FSRS v4.5
  (default weights, 90% recall; Good when right, Again when wrong). A due or new card is scheduled; a right answer
  before it's due only counts; a wrong one is a lapse, due again in 10 minutes. Pure arithmetic in `training/core.ts`.
- Today's review (`reviewQueue`): due cards for the machine's game, most costly first (mistake rate × EV lost per
  mistake). The cap counts reviews answered today in review sessions (any game), not ordinary play or the trainers;
  past it, Keep going (`training.keepGoing`) serves the rest. Graduated = under 2% mistakes (posterior) over 30+ hands
  (Mastered also needs no open mistake: see below).
- Training sessions are Rapid Drill sessions with `sessions.training = { kind: review | weakness | close_calls,
  keepGoing, closeCallPerCoin?, targets? }`. Before each deal, `trainingService.nextDeal` picks the target and the
  worker's `prepareRound(…, target)` → `StatsEngine.prepareDeal` generates a matching hand (pair, else category, else
  any real hand; always within a close-call gap). Weakness targets = Statistics' top 5 confusion pairs by recency-weighted
  EV lost, minus fixed pairs; each deal is 70% a target (by weight), 20% a due card, 10% any hand.
- A table reviews only the cards it can deal (PR #9 review). Cards are family-wide, but a category that is a best
  hold on one pay table need not be on another (NSUD's `D0_2P` never is on Full-Pay Deuces Wild):
  `EngineAPI.trainableLabels(paytableId, coins)` lists a table's best-hold categories, `reviewQueue(…, scope)` keeps
  only those, and Train marks the rest "Not on this table". Review deals are `strict` (`DealTarget.strict`): the card's
  category or an error, never an unrelated hand that would update another card and leave the review due. The Weakness
  Trainer's targets still fall back to a real hand, and its 20% due-card share ignores the daily cap (which governs
  Today's Review only).
- Quiet feedback stays quiet on Train: categories answered in a Free Play session still open with `silent_report`
  (`quietLabels`; Rapid Drill always grades, so it is never quiet) are left out of review and of the Weakness
  Trainer's targets, and their cards show as "Hidden" until it closes. The card update itself still happens atomically
  with the decision. Train re-ranks the weakness list whenever a card changes or a quiet session closes
  (`useReview().version`).
- Tests: `tests/training-core.test.ts`, `tests/training-services.test.ts`, `tests/training-tables.test.ts` (real NSUD
  and Full-Pay analyses from `packages/precomputed/assets`), `e2e/train.spec.ts`.

## Adaptive training, round B (docs/16-ADAPTIVE-TRAINING-ROUND-B.md)

- One strategy chart: `profile.prefs.strategyChart` (Beginner to start, travels with backups). Every place with a chart
  (ladder, analyzer, printed strategy, AI explanation) reads and changes it through `useStrategyChart()`
  (`state/strategy-chart.ts`); none keeps its own. A choice shows before it's saved, and database reads that may predate
  it can't undo it (`chooseStrategyChart` in `state/app-store.ts`), so a PDF or ladder started right after uses it.
  `chartFiguresText` puts the chart's lines and return beside the choice, from the engine's lists.
- Strategy Ladder (Train page): learns the machine's chart top-down. Progress on another chart stays its own; the panel
  names it with a "Switch to …" button. A ladder session keeps the chart it was started with.
  `chartLineIndex` (engine) maps each deal to the chart line that picks its hold; the ladder deals only deals where that
  hold is a best play, so grading agrees with the chart. Step n unlocks the first n practicable lines; 60% of hands are
  the newest line, 40% earlier lines (even); 4 right in a row on the newest line climbs; past the last line it is mixed
  review. Progress lives in the ladder sessions (`training.ladder`); a new ladder on the same table and chart carries
  on from the one with the newest `progressAt` (set at start and on each answer, so closing an old session can't undo
  a Start over), or starts over. Always 5 coins: `fixedBet` in `services/bet.ts`.
- Ladder lessons (`training/LadderLesson.tsx`): `lessonDue` (`training/plans.ts`) says when a new line's lesson comes before
  its first hand, and the lesson takes the table's place, so there's nothing to deal or hold until "Practice line 9"
  (`trainingService.lessonRead` saves only `taught` and `fresh`: the next 2 hands, `LADDER_FRESH`, are all for that line, and
  `ladderSure` lets the table say so; then it says "Mixed practice: lines 1 to 3."). Closing it, `showTable` scrolls the cards into view. `taught` defaults to 0, so a ladder from before lessons shows one only
  with no run in progress. Example and "comes before" line: the engine's `chartLineExample` (the closest lower line in any of
  the line's deals), built on the same `chartPicker` as `chartLineIndex`, which takes a line's holds from `chartNames` (`chart-compare.ts`),
  as the analyzer and the rule after a miss do, so all of them agree on a hand's line; `ladderHand` never deals the example. A button that
  takes another's place waits 400 ms (double taps), and an opened lesson puts the focus on its heading, so Enter can't skip it.
  Leaving one hands the focus to the table's own button, so the table ignores Enter and Space repeating on a `data-play-action` button.
  What the player opened is kept with the hand on the table, so a hand dealt in another tab ends it.
- "Practice line 9" (`practice` in `useSessionActions`) saves the lesson as read and deals, in one action. The lesson stays up
  (`dealing`) until the new hand is there, so the finished hand and its "Deal hand" don't flash by; if the deal fails, the table or
  the unread lesson shows what went wrong, with a retry. The new hand's cards and Check answer wait the same 400 ms (`settling`), or
  the second tap of a double tap would answer it. A lesson opened again ("Got it") only closes.
- In mixed practice, a ladder hand's line shows only after its first answer, from `answered` (`ladderAnswer` clears `pending`, and a climb makes
  another line the newest). The note names the newest line only before the first hand is dealt; after that, just its number.
- What a ladder's holds are worth: the engine's `chartLineValues` (over the same deals the ladder deals, so a line never dealt has
  none), carried by `ladderChart` as `lines[].values`, one for each hold in the order printed, in credits at `coins`. All wording is in
  `training/hold-values.ts`. `training/LadderLines.tsx` has the list (Train page, and `FullLadder`'s dialog, a portal, since the
  lesson is inside the table's felt). `FullLadder` is disabled while a hand waits for its answer (`playing`), and closes if one is dealt.
- What the terms mean: `chartTerms(labels, familyId)` (engine, `chart-terms.ts`) explains the words those labels' names
  use ("type 1", "inside", "straight penalty"; in Deuces Wild "gaps", "straight patterns", "low-end draw"), each with an
  example. `components/ChartTerms.tsx` shows them closed until asked for, under the ladder's chart, in its lessons and
  under the Analyzer's chart line, or shows nothing when none are used. The session note leaves them out: on small phones Deal is
  already below the fold there. The meanings restate `describeHoldUnchecked` in words.
  `packages/engine/tests/chart-terms.test.ts` holds a copy of every text beside a hand-written check of it, and runs the
  checks on every hold of 1 to 4 cards (penalties: on one deal in five). It can't read the words itself: when you change
  a text, change its copy and its check. A new detail in `describeLabel` needs a term too (`tests/print-pdf.test.ts`
  fails when a library chart uses one without).
- Pay Table Switcher: the machine's table plus one or two others of the same game. Each round deals a hand on the
  machine's table (75% one whose best hold differs on another table, `StatsEngine.switcherDeal`; "differs" = no hold is
  optimal on both, via the tie-aware `bestHoldDiffers` shared with Strategy Difference), then the same cards on
  each other table (`state.handPaytableId`; the pay table on screen, the header, decisions and the analyzer link follow
  it). Every table plays at the machine's bet (`fixedBet`). The session panel compares the tables after the round's
  last answer. The Train page shows how often the best hold differs (`switcherDiffer`). A custom table an open or
  paused Switcher compares can't be deleted until that session closes.
- Tests: `tests/ladder-index.test.ts` (line frequencies match the real charts), `tests/ladder-lessons.test.ts` (every line's
  example on every built-in table, checked with the analyzer's own chart lookup), `tests/training-plans.test.ts`,
  `tests/training-services.test.ts` (round B), `tests/training-tables.test.ts` (real 9/6 vs 8/5), `e2e/train.spec.ts`.

## Heuristics (docs/17-HEURISTICS-PLAN.md)

- Route `#/heuristics` (nav after Train): personal cards for a machine's table and bet, and the Rule Lab.
- A rule is local: "hold A over B, unless any of these — then hold B", deciding only deals where both holds exist and
  one is a best play (`ruleDeals` in `packages/engine/src/rules.ts`). `scoreHeuristic` gives the cost if followed
  (exceptions mean "hold B"), the cost without exceptions, how often it decides, how often it's right, and varied
  examples/counterexamples. `evaluateRule` keeps its original skip-the-exception meaning.
- Make cards from my mistakes: the Weakness Trainer's targets become "hold <best> over <what you held>" (same-category
  pairs, such as a kept kicker, are skipped: a rule names holds by label, so it can't tell the two apart); `suggestExceptions` greedily adds up to two conditions (penalty or rank, on either hold) that save at
  least 0.0005 pp and 10% of the remaining cost. Cards live in `heuristicCards` (schema in `future-records.ts`); making
  them again updates the engine's card for the pair (never a Rule Lab card) and keeps an archived card archived. A
  card shows as mastered when its best-hold review cards (round A) in its own game are, by Train's rule on the card's
  own table and bet (`mastered`); while an open quiet
  session holds answers for them it shows neither until the session closes (`heuristicService.mastery`).
- AI (optional, Settings → AI key): Polish with AI rewords a card and adds a mnemonic in the chosen style
  (`aiSettings.mnemonicStyle`: phrase, acronym, rhyme, story). Replies are checked: one sentence per engine exception,
  every number from the facts (Explain's `checkNumbers`), ranks only from the rule; then the words are read back into a
  rule (`heuristic_parse`) that must equal the card's, or nothing is saved. The engine's rule stays shown under AI
  words; the rule and its costs stay the engine's. In the Rule Lab, plain English fills the builder (only the table's
  category codes), and an answer that arrives after you changed the rule, sentence or machine isn't applied.
- Tests: `tests/heuristics-engine.test.ts` (real 9/6 Jacks), `tests/heuristics-services.test.ts` (real engine in
  process, fake AI provider), `e2e/heuristics.spec.ts` (intercepted Anthropic API).

## Printable strategy PDF (docs/18-PRINTABLE-STRATEGY-PLAN.md)

- Heuristics page → "Take your strategy with you": your strategy chart (changing it here changes it
  everywhere) and paper (letter or A4, defaulting by locale), then **Download PDF**. One file: the chart (max bet)
  with the machine's
  non-archived heuristic cards on full pages, then a wallet card on 3.5 × 2 in panels to cut and fold (2, 4 or 6
  panels, type from 7 down to 5 pt).
- A chart line's grouped holds are in order (each has its own priority; the tie-break applies only within one), so
  they're joined with "else", never "or", on the PDF and on Train's ladder chart (`training/chart-text.ts`).
- Under the full-page chart, "What the terms mean" explains the terms its lines use (`chartTerms`, see round B), and
  the penalty cards of the tie-break rule. The wallet card leaves it out: it would shrink the type or add panels on
  every library chart.
- Made in the browser with `pdf-lib` (standard Helvetica fonts, works offline). The library is lazy-loaded from
  `print/strategy-pdf.ts`. `services/print.ts` gathers the content; the engine's `ladderChart` now includes Deuces
  sections and the tie-break rule.
- Tests: `tests/print-pdf.test.ts` (all library tables × tiers × paper: every line printed, everything inside its page
  and panel, the PDF opens; `PRINT_SAMPLES=<dir>` keeps samples), and the "print" test in `e2e/heuristics.spec.ts`.

## Test acknowledgments instead of sleeps

- `apps/web/src/diagnostics.ts` `signal(name)` counts outcomes that leave nothing on screen in
  `window.__perfectDrawSignals` (`photo:read-dropped`, `photo:prepare-dropped`, `explain:reply-dropped`,
  `analyzer:recent-saved`, `print:build-dropped`). Tests poll that count instead of `waitForTimeout`. It is a plain counter on purpose:
  Playwright's clock (`page.clock.install()`) stubs the performance timeline, so performance marks read as zero under it
  (the mark is still made, for the browser's performance tools).
- Checks that something did *not* happen after a delay (the recent-hands save) install Playwright's clock, take the
  signal count *before* the input changes, then jump past the delay with `page.clock.runFor(…)` and compare, so a save
  scheduled by the change can't land before the baseline.
- The responsiveness check (mobile Rapid Drill feedback under 50 ms, tagged `@timing` in `e2e/play.spec.ts`) runs as
  its own Playwright project `timing`, in a fresh worker after the `e2e` project, so ~30 earlier tests in the same
  browser don't skew its measurement. If an `e2e` test fails, it is reported as "did not run"; run it alone with
  `pnpm --filter @perfect-draw/web exec playwright test --project=timing --no-deps` (without `--no-deps`, Playwright
  runs the whole `e2e` project first). The visual and offline configs declare their own single project.

## Today's review and the Weakness Trainer (docs/21-REVIEW-AND-WEAKNESS.md)

- **Two jobs.** Today's review keeps every hold you've played fresh (cards on their FSRS schedules). The Weakness
  Trainer fixes particular costly mistakes (confusion pairs). The Train page says so in "Review or Weakness Trainer?";
  the doc has a side-by-side table.
- **Review = a set number of hands** (`prefs.reviewLength`, default 50, 10–200; "Another round" adds more). State is
  in `training.review`; the pure logic is in `training/core.ts`:
  - **Each hand:** a miss from this session 3 hands later (twice at most), then due cards (costliest first, once
    each), then 15% ordinary hands and the rest split between the card coming due soonest and holds had fewer than 5
    times (weighted by `meanGap × √frequency`).
  - **Schedules:** early right answers don't move a schedule.
  - **In the table's top line** (`ReviewTag`, `useReviewProgress` in `training/TrainingNote.tsx`): "6/50 · 2 due";
    "?" beside the gear says why the hand was dealt, never which hold is best. Only the end-of-review summary is a box.
  - **No longer used:** `prefs.dailyReviewCap` and `training.keepGoing` (kept for parsing).
- **Worker:** `labelCatalog(paytableId, coins)` (each best-hold category's frequency and mean gap per coin; replaces
  `trainableLabels` for review), `pairStreaks(paytableId, coins, pairs, limit)` (a pair's run of right first
  answers on its own hands, raw history plus `pairHistory`; null when the table never deals the pair) and
  `pairHits(paytableId, coins, canonicalHandId, pairs)` (which pairs a dealt hand belongs to, by the same rule).
- **A pair's hands** (`packages/engine/src/pairs.ts`, the one rule for deals, hits, runs and archiving): the right hold is
  best, and the wrong one can be held and costs EV. Never "the wrong hold is the runner-up", nor any hand with that best
  hold: those marked mistakes fixed without testing them.
- **Retention:** archiving decisions also writes `pairHistory` (Dexie v8; the newest 10 first answers to each missed
  pair's own hands, `kind: "confusion"`), so a fixed pair stays fixed. It's in backups. Rows from before (`"runner_up"`)
  count only as far as they prove the hand was the pair's.
- **Weakness Trainer:**
  - **Targets:** the top 5 costly pairs, leaving out fixed pairs (10 right in a row on their hands)
    and quiet-session categories. Never by the hand type's own rate: that hid a situation missed 7 times out of 7.
    Candidates are read 15 at a time until five unfixed ones are found.
  - **In a session:** each target's run is kept (`targets[].streak`). Every hand of a pair updates its run, however it
    was dealt (`pendingPairs`, set on deal). Saved runs are brought up to date from history on every deal and before
    each first answer, so answers in other sessions count (a paused trainer can't "fix" a pair history doesn't); a
    pair leaves at 10
    (`training.fixed`, one entry per pair: `addFixed`), and targets are re-read every 25 hands (`targetsAt`).
  - **In play:** in the table's top line ("Weakness 4 pairs · 2 fixed", `WeaknessTag`); the list button beside the gear
    opens compact rows on the felt (`WeaknessStrip`: short hold names, a 10-step run meter, fixed pairs on one line).
    The closed report keeps the full list (`.weakness-pairs`: best hold, "your hold: …", "9/10"; fixed in green).
  - **Mix:** 70% targets, 10% due cards, 20% ordinary hands.
- **Mastered** (`mastered`, one rule for Train and Heuristics): the card graduated and none of its pairs on this table and
  bet is still unfixed (`trainingService.mistakes`, one Statistics read shared with the targets; never read while
  playing). Withheld for anything an open quiet session may have touched, and for cards the table can't deal.
- **Plumbing:** `trainingService.nextDeal` returns `{ target, review?, weakness? }`, and `services/play.ts` records them
  on deal and on the first answer.
- **Tests:** `tests/training-core.test.ts`, `tests/training-services.test.ts`, `tests/training-tables.test.ts`,
  `e2e/train.spec.ts`.

## Context analysis and the AI coach (docs/19-CONTEXT-ANALYSIS-PLAN.md)

- **Statistics → "When your mistakes happen".** `analyzeContext` in `packages/engine/src/context.ts`, via
  `StatsReportView.context`. It reads all recent decisions for timing; only in-scope first answers are analyzed.
  - **Situations:** decision time, hand in the session, the first 10 hands after changing pay table (Pay Table
    Switcher hands left out), the previous answer, and the previous Free Play draw.
  - **Expected mistakes:** your own rate on each hand type, shrunk toward your overall rate, leaving the hand itself
    out. A difference counts at 30+ hands when its 95% interval excludes zero.
  - **Coverage:** decisions not yet archived (90 days).
- **AI coach report.** `ai/coach.ts` and `components/CoachReportPanel.tsx`.
  - **Facts:** `coachFacts`, from the report only.
  - **Reply:** `{ headline, wins, focus, plan }`. Every number and its unit is checked (`coachProblem`), with one retry. Costs are
    percentages of the bet; saved reports from prompt version 1 are in credits and say so (`inCredits`).
  - **Saved** in `coachReports` (Dexie v7), with its scope and facts, and listed per pay table and bet.
  - **Backups:** included. `backup.ts` `ADDED_LATER` lets backups made before the table existed restore with none.
- **Tests:** `packages/engine/tests/context.test.ts` (difficulty adjustment, intervals, placement), `tests/coach.test.ts`
  (facts, checks, retry, save/list/delete, backups), and `e2e/statistics.spec.ts` "when mistakes happen…".

## iPhone Home Screen app (docs/20-IPHONE-PLAN.md)

- **Install:** deploy, open in Safari on the iPhone, Share → Add to Home Screen. Settings → "Use it like an app"
  (`components/InstallPanel.tsx`) shows the steps, or says it's open from the Home Screen.
- **`index.html`:** `viewport-fit=cover` and the `apple-mobile-web-app-*` tags. Safe-area padding (`env(safe-area-inset-*)`)
  on the app shell, modals and toasts; on a phone on its side the top bar and header color run under the notch to the
  screen's edges, their content doesn't. On iOS, fields are at least 16 px so Safari doesn't zoom.
- **Saving files** (`services/save-file.ts`): on a touch device that can share files, the strategy PDF and backups go to
  the share sheet from a tap of their own ("Save or share the PDF", the backup toast's "Save or share"); elsewhere they
  download. Toasts with an action stay until dismissed, and stay after an action that returns false (to retry).
  - **Backups:** `backupService.prepare()` makes the file without recording it; `markExported(snapshotCount)` records it
    once the share succeeds (`export()` does both, for downloads). A cancelled or failed share records nothing.
  - **PDF:** a prepared PDF is tied to its machine, chart and paper; changing any of them drops it and any running build
    (signal `print:build-dropped`).
- **Session header on phones** (≤680 px): one row, with the machine name and Pause/Resume and Close session as 44 px icon
  buttons. Their text is clipped, not removed, so the names stay. The detail line shows only what a custom name leaves
  out (`table/session-title.ts`); the mode eyebrow shows only when paused; the open-sessions rail hides on the session
  screen when that session is the only one open. Below 360 px the pay table tightens its padding so 320 px fits.
- **No page slides sideways** (`e2e/sideways.spec.ts`: every route with saved data, 320 to 1440 px).
  - Above 680 px the header is one row, and the links scroll in whatever room the brand and bankroll leave, so there is no
    width to keep in step with the number of links or the size of the bankroll. All nine fit from about 1180 px. Phones
    upright keep their own row of links. `AppHeader` scrolls the current page's link, or one reached with Tab, into view, and
    leaves links the player swiped away where they are.
  - Text that shows a player's own name uses `overflow-wrap: anywhere`: a name can be 100 letters without a space.
  - A box that scrolls sideways needs `position: relative` if it holds `.visually-hidden` text (`.table-scroll`):
    otherwise that text isn't clipped with the rest and widens the page.
- **App updates** (`src/updates.ts`, `components/UpdateNotice.tsx`; VitePWA `registerType: "prompt"`, registered by the
  app itself because VitePWA's client reloads every tab):
  - **A new version waits.** The old one keeps all its own precached files. "Update now" (a button in a status region)
    appears in the header's top row, where it covers and moves nothing. Tapped, the new version takes over and that page
    reloads; left alone, it starts at the next full close and reopen. Nothing else reloads the page.
  - **Checks:** at launch, and when the app comes back to the front (at most once a minute).
  - **Several tabs:** updating one never reloads another. The others keep running, but files they hadn't loaded are gone,
    so they offer "Update now" too.
  - **Code loaded on first use:** wrap each `import()` in `loadPart(name, …)`. The AI SDKs and HEIC converter aren't
    precached, so an old version can't fetch them after a deploy; the failure looks for the update and says to press
    "Update now" (or to check the connection). The engine worker does the same. An API key that isn't remembered is lost
    in the reload, and the AI message says so.
  - The dev server has no service worker, so the button never appears there or in the screenshot baselines.
  - **Tests:** `tests/updates.test.ts`, `e2e/updates.spec.ts` (a stand-in service worker) and `e2e/pwa.spec.ts`, which
    updates between two builds (`e2e/two-versions.ts` makes the second by renaming the first's files). In CI,
    `scripts/check-updates.mjs` checks the built files: the service worker waits and keeps all the code the running
    version needs, and the app registers it. CI doesn't run the offline suite: run `pnpm build`, then
    `pnpm test:offline`, when changing any of this.
- **Tests:** `e2e/iphone.spec.ts` (iPhone 13 size, touch and user agent in Chromium, with a stubbed share sheet).

## Where a page opens (`hooks/usePageScroll.ts`)

- A new page opens at its top, and so does a closed session's report, which replaces the table without a new address
  (`view` in `App.tsx`). Switching between open tables doesn't scroll: the cards and buttons stay where they were.
- Back and Forward return to where the player left that page. Each history entry gets an id in `history.state`; the
  places are kept in memory, and in `sessionStorage` while the app is hidden, so Back still works after a reload. A page
  that loads late (Statistics, Cruise) is followed as it grows, until the player's first tap, key or scroll.
- A change of search alone doesn't scroll. The link of the page already open goes to its top.
- The browser's own restoring is off except across a reload. A link to a section scrolls there itself, skips it when
  Back or a reload is returning to a place (`isReturning`), and needs a `scroll-margin-top` that clears the sticky header.
- **Tests:** `e2e/scroll.spec.ts`.

## Performance notes

- **Formatters are made once.** `Intl.NumberFormat`/`DateTimeFormat` objects are module constants (`money`, `credits`,
  `dateTime`, `plural`, `grouped` in `components/UiHelpers.tsx`); building one costs far more than using it. Don't
  call `toLocaleString()` or `new Intl.*` in code that renders on every hand. The pay table (`table/PayTable.tsx`) is
  memoized on its table, bet and lit rows. Together these took Rapid Drill feedback from about 50–64 ms to about
  20–35 ms here.
- **Training data** (`getTrainingContext(key).getData()`: every deal's hold categories at three levels, preferences
  and EVs) describes each held set once (`trainingShape` in `packages/engine/src/training.ts`). The penalties are
  counted per deal, exactly as `describeHoldUnchecked` counts them; `tests/training-shape.test.ts` checks this
  against the full description in every family. A table's first Train charts went from about 12 s to about 4 s.
- Hold names say "1 straight pattern" and "2 straight patterns" (singular for one).
- Leaving a page clears error toasts in an effect after the route changes (`hooks/useRoute.ts`), never inside a state
  update: React can run updaters during render.
