#!/usr/bin/env sh
# Fast gate for the session-telemetry hook (docs/SESSION_TELEMETRY.md). It runs async on every tool
# call, so it exits without starting Node unless this project has Kilamu state (`kilamu init`). The Node
# side re-checks trust and `telemetry.enabled` before recording anything.
D="${KILAMU_DATA_DIR:-${CLAUDE_PROJECT_DIR:-.}/.kilamu}"
[ -f "$D/.trust-token" ] || exit 0
. "$(dirname "$0")/profile.sh"
kilamu_hook_allowed telemetry || exit 0
command -v node >/dev/null 2>&1 || exit 0
node --disable-warning=ExperimentalWarning "$(dirname "$0")/../src/observability/session-telemetry/hook-main.ts" >/dev/null 2>&1
exit 0
