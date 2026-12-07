# shellcheck shell=sh
# Hook profiles (policies.hookProfile in the project config), sourced by the shell hooks.
#   none     no Kilamu hook does anything
#   minimal  the PreToolUse guard only
#   core     guard, pre-flight scan, and the execution lifecycle (session start and end, pre-compact, task completed)
#   full     every hook (the default, and the behaviour before profiles existed)
# Each hook in a profile still obeys its own switch. A missing or unknown value counts as full, so a broken
# config never switches anything off. Same table as scripts/kilamu_common.py and src/cli/hook-gate.ts.
# Idea adapted from ecc (ECC_HOOK_PROFILE); see THIRD_PARTY_NOTICES.md.
kilamu_hook_allowed() {
  _kp_cfg="${KILAMU_DATA_DIR:-${CLAUDE_PROJECT_DIR:-.}/.kilamu}/config.json"
  [ -f "$_kp_cfg" ] || return 0
  _kp=$(sed -n 's/.*"hookProfile"[[:space:]]*:[[:space:]]*"\([a-z]*\)".*/\1/p' "$_kp_cfg" 2>/dev/null | head -n 1)
  case "$_kp" in
    none) return 1 ;;
    minimal) [ "$1" = guard ] ;;
    core)
      case "$1" in
        guard | preflight | session-start | pre-compact | task-completed | session-end) return 0 ;;
        *) return 1 ;;
      esac ;;
    *) return 0 ;;
  esac
}
