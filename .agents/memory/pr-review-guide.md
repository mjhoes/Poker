---
name: PR review guide
description: The required review source of truth and reporting rules for this project.
---

Before reviewing any pull request, read `REVIEW.md` from the current default branch, not from the PR branch. Treat it as the source of truth for this project's review focus and skip rules.

**Why:** the user asked that every PR review use the merged copy of `REVIEW.md`.

**How to apply:** fetch or read the current default-branch copy before each review; classify findings as Important or Nit, include file and line evidence, report at most five nits, and on later rounds review only changes since the prior review. Skip checks already covered by CI and Repl-only screenshot or `@timing` differences.
