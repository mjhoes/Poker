# Perfect Draw

A video poker trainer: a client-only React PWA (`apps/web`) on a deterministic strategy engine (`packages/engine`).
`replit.md` is the long-form design record, one section per feature round, and `.agents/memory/` holds decisions
that have to survive refactors. Read the section for the area you're changing; you don't need all of it.

## Checks

- `bash scripts/check.sh` runs what has to pass before a PR: precompute check, typecheck, unit tests and the web
  build. It takes about 4 minutes. A Stop hook runs it at the end of cloud-session turns that changed something.
- The browser suites need the Vite server on port 5000. Playwright starts it (or reuses one that's running), so just
  run them from `apps/web`:
  - `npx playwright test --project=e2e` for the main flows (about 6 minutes);
  - `npx playwright test -c playwright.visual.config.ts` for screenshot baselines.
- Screenshot baselines only match the browser and fonts that made them. CI makes them in the
  `mcr.microsoft.com/playwright:v1.65.1-noble` image, so update them there (see `.claude/skills/verify/SKILL.md`), not
  on a dev machine, or CI fails.
- The `@timing` test (drill feedback under 50 ms) measures the machine as much as the app, so CI runs it as its own
  non-blocking step. A miss of a few milliseconds on a slower machine isn't a regression.
- To check a change in the running app, follow `.claude/skills/verify/SKILL.md`.

## How work flows here

- Claude works on its session branch and opens PRs into `claude/video-poker-training-app-o3n9et`, the default
  branch, only when the owner asks. Replit reviews and merges; Claude never approves or merges.
- `REVIEW.md` says what reviews here look for. Use it for a self-review before opening a PR.
- After a PR merges, restart the session branch from the default branch before new work.

## Rules, and why

- No backend, database server or login: the app has to work offline as a Home Screen app, and players' data stays
  on their device (IndexedDB through Dexie).
- All expected-value and strategy math lives in `packages/engine` and is deterministic. Never let an LLM compute or
  "correct" a number: the AI coach only explains numbers the engine produced, and its output is checked against them.
- Players bring their own AI keys, entered in the browser. Never add a key, or a server that holds one, to the repo.
- A correction or retry must not erase the player's original mistake or change a paid hand's outcome, because the
  statistics and the training queue are built from those records.
- Changes to saved records (`packages/shared/src/records.ts`) need schema defaults, so older saved data still
  loads.
- Phones are the main screen. Check new layouts at 390, 375 and 320 px wide and keep accessible names stable: the
  e2e tests select by role and name.
