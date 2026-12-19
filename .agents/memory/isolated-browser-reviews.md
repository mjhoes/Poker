---
name: Isolated browser reviews
description: Running Playwright against an isolated PR worktree without touching the user's preview.
---

For isolated PR browser checks, use a temporary Playwright config with an explicit `baseURL` for that worktree's Vite port. The repository's standard config can target the main preview even when the test command runs from a detached review worktree.

**Why:** A first review run accidentally exercised the running main app rather than the PR checkout, so assertions failed against the older interface. With `pnpm --filter @perfect-draw/web`, Playwright resolves its config path from `apps/web`, not the workspace root.

**How to apply:** Create the temporary config under the review worktree, set `baseURL` to the isolated server, and pass its path relative to the filtered package cwd (for example, `../../generated-artifacts/review.playwright.config.ts`). Remove the worktree and stop its server after review.
