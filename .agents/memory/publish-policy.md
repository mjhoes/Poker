---
name: Publish from GitHub commit
description: Publish only from a clean commit on the default branch in GitHub so the footer build stamp is traceable.
---

Publish only from a commit that is on GitHub on the default branch, after pulling and with no local edits (`git status --porcelain --untracked-files=no` clean).

**Why:** the user asked that the published footer build stamp show a real GitHub commit without `+changes` so anyone can look up the running build.

**How to apply:** before suggesting or running a publish, sync the workspace to `origin/claude/video-poker-training-app-o3n9et` with no uncommitted edits or unpushed local checkpoint/merge commits on top. If local changes need to be kept, push them to a branch, open a PR, wait for green CI, merge it, and reset cleanly to `origin/claude/video-poker-training-app-o3n9et` before publishing.
