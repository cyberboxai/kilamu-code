#!/usr/bin/env sh
# Fast gate for the opt-in pre-flight scan (scripts/preflight.py). Bash runs often, so Python starts only in a
# project with trusted Kilamu state, a hook profile that includes it, and features.preflight set to true.
# Advisory: it never blocks unless policies.preflightMode is "ask". Fails open: any error lets the call run.
D="${KILAMU_DATA_DIR:-${CLAUDE_PROJECT_DIR:-.}/.kilamu}"
[ -f "$D/.trust-token" ] || exit 0
grep -Eq '"preflight"[[:space:]]*:[[:space:]]*true' "$D/config.json" 2>/dev/null || exit 0
. "$(dirname "$0")/profile.sh"
kilamu_hook_allowed preflight || exit 0
command -v python3 >/dev/null 2>&1 || exit 0
python3 "$(dirname "$0")/../scripts/preflight.py" hook 2>/dev/null
exit 0
