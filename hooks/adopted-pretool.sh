#!/usr/bin/env sh
# Opt-in PreToolUse checks adopted from ECC and OMC (ADOPTION.md, src/adopted/). Off by default: does nothing
# unless this project has trusted Kilamu state and its config.json has an "adopted" section; the Node side
# then requires adopted.enabled=true. KILAMU_ADOPTED=off turns it off. Fails open: always exits 0.
[ "${KILAMU_ADOPTED:-on}" = "off" ] && exit 0
D="${KILAMU_DATA_DIR:-${CLAUDE_PROJECT_DIR:-.}/.kilamu}"
[ -f "$D/.trust-token" ] || exit 0
grep -q '"adopted"' "$D/config.json" 2>/dev/null || exit 0
command -v node >/dev/null 2>&1 || exit 0
node --disable-warning=ExperimentalWarning "$(dirname "$0")/../src/adopted/pretool-main.ts"
exit 0
