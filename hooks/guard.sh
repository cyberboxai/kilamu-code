#!/usr/bin/env sh
# Fast gate for the PreToolUse guard (src/safety/guard.ts). Unlike the other Kilamu hooks it runs in every
# project, initialised or not: its decisions come from the tool call alone and need no project state.
# Trusted Kilamu state (`kilamu init`) only adds loop detection. KILAMU_GUARD=off turns it off.
[ "${KILAMU_GUARD:-on}" = "off" ] && exit 0
command -v node >/dev/null 2>&1 || exit 0
payload=$(cat)
# Read is the most frequent tool: only start Node when the path looks like a secret file.
case "$payload" in
  *'"tool_name":"Read"'* | *'"tool_name": "Read"'*)
    printf '%s' "$payload" | grep -Eq '\.env|id_(rsa|dsa|ecdsa|ed25519)|\.pem"|\.key"|credentials|\.npmrc|\.pgpass|\.netrc' || exit 0 ;;
esac
printf '%s' "$payload" | node --disable-warning=ExperimentalWarning "$(dirname "$0")/../src/safety/guard-main.ts"
exit 0
