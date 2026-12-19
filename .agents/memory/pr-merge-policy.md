---
name: PR merge gate
description: Project rule requiring CI to be green before any PR merge.
---

Wait for the CI run on the current PR head to finish green before merging any pull request. Do not merge while required checks are pending, in progress, or failing. Treat a step explicitly configured as non-blocking according to the overall job conclusion.

**Why:** the user asked to wait for CI to be green before merging any PR.

**How to apply:** Before merging, verify that the latest PR head SHA matches the completed CI run and that all blocking jobs succeeded.
