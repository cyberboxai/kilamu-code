#!/usr/bin/env sh
# Kilamu Code compact runner: run a command, save the full (redacted) log under .kilamu/state/logs/,
# print a compact version that keeps every error line it can, and exit with the command's exit code.
# Usage: run_compact.sh <command...>   (one argument runs through sh -c)
# Fails open: without python3 the command runs with untouched output.
SELF="$0"
RESOLVED="$(readlink -f "$SELF" 2>/dev/null || true)"
[ -n "$RESOLVED" ] && SELF="$RESOLVED"
DIR="$(cd "$(dirname "$SELF")" && pwd)"
if ! command -v python3 >/dev/null 2>&1; then
  if [ "$#" -eq 1 ]; then exec sh -c "$1"; else exec "$@"; fi
fi
exec python3 "$DIR/compact_output.py" run -- "$@"
