#!/usr/bin/env sh
# Fast gate for the opt-in read-tracking hook (ADR-017). Read runs often, so we
# avoid starting Node unless the project enabled context.trackReads, and then run
# a slim entry point instead of the full CLI (which loads every module).
CFG="${KILAMU_DATA_DIR:-${CLAUDE_PROJECT_DIR:-.}/.kilamu}/config.json"
[ -f "$CFG" ] || exit 0
. "$(dirname "$0")/profile.sh"
kilamu_hook_allowed track-read || exit 0
grep -Eq '"trackReads"[[:space:]]*:[[:space:]]*true' "$CFG" 2>/dev/null || exit 0
command -v node >/dev/null 2>&1 || exit 0
node --disable-warning=ExperimentalWarning "$(dirname "$0")/../src/context/read-hook-main.ts" >/dev/null 2>&1
exit 0
