---
name: verify
description: Check a change in Perfect Draw by running the app in a phone-size browser the way a player would, then report screenshots and what was checked. Use before committing any change to the interface, the play flow or saved data.
---

# Verify a change in the running app

Tests passing isn't enough for interface work here: a layout can pass every test and still clip on a 375 px
iPhone. So for every change, go through the part that changed in a real browser, try something that should fail,
and show screenshots.

## Start

From a fresh clone (cloud session, no screen, test data only):

```bash
pnpm install --frozen-lockfile
[ -d apps/web/public/analyses ] || pnpm precompute   # strategy analyses the app loads; about a minute
```

Nothing else to start: Playwright starts the Vite server on port 5000 (or reuses a running one). In a cloud session
Chromium is preinstalled and `playwright.config.ts` finds it with `which chromium`. Never run `playwright install`
there. If `which chromium` finds nothing, put a symlink to `/opt/pw-browsers/chromium-*/chrome-linux/chrome` named
`chromium` on your PATH.

## Drive the app

Write a throwaway spec in `apps/web/e2e/`, add it to `testMatch` in `apps/web/playwright.config.ts`, and run it
from `apps/web` with `npx playwright test e2e/<name>.spec.ts --project=e2e --trace off`. Delete the spec and run
`git checkout playwright.config.ts` when you're done, so neither gets committed.

Reuse what the suites already do instead of clicking through setup by hand:

- `e2e/play-helpers.ts`: `createPlayTable(page, { mode, lines, amount })` creates a wallet and a machine and opens a
  session; `readPlayState(page)` returns sessions, decisions, wallets and ledger from IndexedDB; `chooseMask(page,
  mask)` sets the held cards (bit i = card i).
- The current hand's analysis, best hold included, is in the app store:
  `useAppStore.getState().sessions[activeSessionId].state.analysis` (see `bestMask` in `e2e/visual.spec.ts`).
  Hold anything else to reach the "A different hold was stronger" review.
- For repeatable deals, copy `seededPage()` from `e2e/visual.spec.ts`: it seeds the engine worker's random numbers
  and fixes the clock.
- Phones: `page.setViewportSize({ width: 390, height: 844 })`, then 375 and 320 (iPhone Display Zoom). Check
  `document.documentElement.scrollWidth` is the viewport width. Also compare `scrollWidth` with `clientWidth` inside
  any box with `overflow: hidden`, because clipping there doesn't widen the page.
- Screenshots: `locator.screenshot()` or `page.screenshot()` into the scratchpad. Use `deviceScaleFactor: 2` for
  ones the owner will see, then look at them yourself before sending.

For each change, cover:

1. The changed screen at 390, 375 and 320 px wide, plus 1280 if it also renders on desktop.
2. Something that should fail or be refused: a bet larger than the wallet, an empty name, a setting turned off,
   a closed session.
3. A reload (`page.reload()`): saved state comes back from IndexedDB unchanged.
4. Roles and names: new controls are reachable with `getByRole` and a stable name. Text hidden on phones has to stay
   available to screen readers: clip it like `.visually-hidden`, don't use `display: none`.

## Report

List what you ran, what you saw (with screenshots), and what you couldn't check. The main one: Safari on a real
iPhone isn't available, only Chromium at iPhone sizes.

## Screenshot baselines

`npx playwright test -c playwright.visual.config.ts` compares against `e2e/__screenshots__/`. Baselines only match
the browser and fonts that made them, and CI uses `mcr.microsoft.com/playwright:v1.65.1-noble`. So when a change is
meant to alter a baseline, regenerate it in that image, from the repo root with Docker running (in a cloud session,
start the daemon with `dockerd > /tmp/dockerd.log 2>&1 &`). This copies the checkout into the container, so your own
`node_modules` stays untouched, and copies only the images back:

```bash
mkdir -p /tmp/shots && docker run --rm --network host --ipc=host -v "$PWD":/src:ro -v /tmp/shots:/out \
  -v /root/.ccr/ca-bundle.crt:/ca.crt:ro -e NODE_EXTRA_CA_CERTS=/ca.crt -e npm_config_cafile=/ca.crt \
  mcr.microsoft.com/playwright:v1.65.1-noble bash -c '
  mkdir /work && cd /src && tar --exclude=node_modules --exclude=./.git --exclude=./generated-artifacts -cf - . | tar -xf - -C /work
  cd /work && npm install -g pnpm@10.26.1 && CI=1 pnpm install --frozen-lockfile
  [ -d apps/web/public/analyses ] || pnpm precompute
  cd apps/web && npx playwright test -c playwright.visual.config.ts --update-snapshots=changed
  cp e2e/__screenshots__/*.png /out/'
cp /tmp/shots/*.png apps/web/e2e/__screenshots__/
```

The CA bundle lines are for a cloud session's proxy; leave them out elsewhere. Look at every updated image before
committing it, and note that the dev server on port 5000 must not already be running on the host (`--network host`
would make the container reuse it, which is harmless but slower to reason about).
