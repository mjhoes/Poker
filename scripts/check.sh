#!/bin/bash
# The checks that have to pass before a PR. Runs from a fresh clone on Ubuntu: in cloud sessions (through the Stop
# hook in .claude/hooks/on-stop.sh) and in CI. The browser suites are slower, so they run in CI only (see
# .github/workflows/ci.yml); run them yourself from apps/web when a change touches the interface.
set -u
cd "$(dirname "$0")/.."

failed=()
step() {
  local name="$1"; shift
  echo "== $name"
  if ! "$@"; then failed+=("$name"); fi
}

# Dependencies and the generated analysis assets, only when they're missing (a fresh clone, or assets from before the
# charts had files of their own).
if [ ! -d node_modules ]; then
  pnpm install --frozen-lockfile || { echo "check.sh: pnpm install failed"; exit 1; }
fi
if ! ls packages/precomputed/assets/*.charts.json apps/web/public/analyses/*.charts.json >/dev/null 2>&1; then
  step "precompute" pnpm -s precompute
fi

step "precompute check" pnpm -s precompute:check
step "typecheck" pnpm -s typecheck
step "unit tests" pnpm -s test
step "web build" pnpm -s --filter @perfect-draw/web build
step "update safety of the build" node scripts/check-updates.mjs

if [ ${#failed[@]} -gt 0 ]; then
  echo "check.sh: failed: ${failed[*]}"
  exit 1
fi
echo "check.sh: all checks passed"
