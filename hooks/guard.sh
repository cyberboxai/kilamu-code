#!/usr/bin/env sh
# Fast gate for the PreToolUse guard (src/safety/guard.ts). Like every Kilamu hook it does nothing unless
# this project has trusted Kilamu state (`kilamu init`). KILAMU_GUARD=off turns it off.
[ "${KILAMU_GUARD:-on}" = "off" ] && exit 0
D="${KILAMU_DATA_DIR:-${CLAUDE_PROJECT_DIR:-.}/.kilamu}"
[ -f "$D/.trust-token" ] || exit 0
. "$(dirname "$0")/profile.sh"
kilamu_hook_allowed guard || exit 0
command -v node >/dev/null 2>&1 || exit 0
payload=$(cat)
# Read is the most frequent tool: only start Node when the path looks like a secret file.
case "$payload" in
  *'"tool_name":"Read"'* | *'"tool_name": "Read"'*)
    printf '%s' "$payload" | grep -Eq '\.env|id_(rsa|dsa|ecdsa|ed25519)|\.pem"|\.key"|credentials|\.npmrc|\.pgpass|\.netrc' || exit 0 ;;
esac
printf '%s' "$payload" | node --disable-warning=ExperimentalWarning "$(dirname "$0")/../src/safety/guard-main.ts"
exit 0
