#!/bin/bash
# .claude/hooks/on-stop.sh: runs scripts/check.sh when Claude wants to end its turn in a cloud session.
# Exit 0 lets Claude stop; exit 2 sends it back with the failures on stderr. Any other exit code would read as a
# broken hook, so every failure path below ends in exit 2.

# Only in cloud sessions: on a laptop, hooks run outside any sandbox.
[ "$CLAUDE_CODE_REMOTE" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 2

# Skip turns that changed nothing since the last passing run (a question answered, a PR comment read): the
# fingerprint covers the commit, the changed paths and their contents, untracked files included.
state=/tmp/perfect-draw-check
fingerprint=$( { git rev-parse HEAD; git status --porcelain; git diff HEAD; git ls-files --others --exclude-standard | xargs -r cat 2>/dev/null; } | sha256sum | cut -d' ' -f1)
[ "$(cat "$state.passed" 2>/dev/null)" = "$fingerprint" ] && exit 0

if bash scripts/check.sh > "$state.log" 2>&1 < /dev/null; then
  echo "$fingerprint" > "$state.passed"; rm -f "$state.tries"; exit 0
fi

# Still failing after three tries, so let Claude stop and say so.
echo try >> "$state.tries"
if [ "$(wc -l < "$state.tries")" -gt 3 ]; then
  rm -f "$state.tries"
  echo '{"systemMessage": "scripts/check.sh is still failing after three tries"}'
  exit 0
fi

# Show Claude what failed, and send it back.
echo "scripts/check.sh failed:" >&2
tail -n 80 "$state.log" | tail -c 8000 >&2
echo "If a check is wrong or you can't reach something, don't work around it. Say what's blocking you." >&2
echo "Checks failed"
exit 2
