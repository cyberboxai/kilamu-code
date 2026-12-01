# Claude Code hook capabilities (verified notes)

Source: https://code.claude.com/docs/en/hooks, fetched 2026-12-01. Installed version at that date: Claude Code 2.1.333 (`kilamu doctor`). Only what the page states is recorded here; items the page does not state are marked NOT STATED. These notes back the wiring of the Python capability scripts (repo map, post edit checks, triage, compact output).

Location note: the mission asked for `.kilamu/docs/hooks-notes.md`. `.kilamu/` is Kilamu's git ignored runtime data dir (root `.gitignore` and the `*` file `kilamu init` writes), so a note there could not be committed. It lives in `docs/` with the other technical notes.

## Events

34 events, among them `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `PreCompact`, `PostCompact`, `FileChanged`, `SessionEnd`.

## Matcher syntax

- Only letters, digits, `_`, `-`, spaces, `,` and `|`: an exact name or a list of exact names (`Edit|Write`, `Edit, Write`).
- Any other character: an unanchored JavaScript regular expression (`Edit.*` also matches `NotebookEdit`; use `^Edit$` for a whole match).
- `*`, empty or omitted: every tool. Case sensitivity: NOT STATED.
- File edit tools named in the page: `Edit`, `Write`, `NotebookEdit`. `MultiEdit` is NOT STATED; Kilamu's existing guard matcher already lists it, so the new matcher keeps it (an exact name that never fires costs nothing).

## Input on stdin

- Common: `session_id`, `prompt_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `permission_mode`, `effort`, `hook_event_name` (plus `agent_id`, `agent_type` inside subagents).
- PreToolUse: `tool_name`, `tool_input`, `tool_use_id`. Edit input: `file_path` (always absolute), `old_string`, `new_string`, `replace_all`. Write input: `file_path`, `content`.
- PostToolUse: the same plus `tool_response` and `duration_ms` (summary level reading of the page).

## Returning feedback to the model

- Exit 0: JSON on stdout is applied. Claude never sees stderr from an exit 0 hook.
- Exit 2: stderr is the reason. PreToolUse: the call is blocked. PostToolUse: stderr is shown to Claude; the tool already ran.
- Other exit codes: non blocking, the action goes ahead.
- PostToolUse JSON: `decision: "block"` with `reason` adds the reason next to the tool result (Claude still sees the original output). `hookSpecificOutput.additionalContext` is wrapped in a system reminder for Claude. `hookSpecificOutput.updatedToolOutput` replaces the output before Claude sees it. `systemMessage` is shown to the user. `suppressOutput` has no effect.
- **Used by `scripts/hooks/post_edit_checks.py`:** exit 0 with `{"decision": "block", "reason": ...}` on failure, nothing at all on success.

## Rewriting tool input (PreToolUse)

- `hookSpecificOutput.updatedInput` replaces the whole input object. It pairs with `permissionDecision: "allow"` (auto approves) or `"ask"` (shows the edited input to the user). Values: `allow`, `deny`, `ask`, `defer`; precedence `deny > defer > ask > allow`.
- An explicit statement that rewriting works for Bash: NOT STATED (the page says it has no effect on Monitor commands, implying it does for ordinary Bash).
- Behaviour of `updatedInput` without a `permissionDecision`: NOT STATED.

## Timeouts and failures

- `timeout` in seconds per handler. Default 600 for command hooks (30 for `UserPromptSubmit`, `PreModelSwitch`, `PostModelSwitch`; 10 for `MessageDisplay`).
- On timeout the hook is cancelled and its output discarded; a timed out PreToolUse hook does not block the call. A hook that cannot start is a non blocking error. `onFailure: "block"` (2.1.295 or later) inverts that; Kilamu never sets it, so its hooks fail open.
- `async: true` runs in the background, cannot block or rewrite, and its timeout is not enforced.

## Plugin environment

`${CLAUDE_PLUGIN_ROOT}` (plugin install dir), `${CLAUDE_PROJECT_DIR}` (project root where the session started, unchanged in worktrees) and `${CLAUDE_PLUGIN_DATA}` are exported to hook processes.

## Wiring decision: compact output runner (capability 4)

Option chosen: **a short rule**, not a PreToolUse rewrite. `agents/developer.md` and `skills/orchestrate/SKILL.md` tell agents to run noisy commands (tests, builds, installs) as `kilamu-run <cmd>` (`bin/kilamu-run` calls `scripts/run_compact.sh`).

Why: a rewrite is possible (`updatedInput`), but the page documents it only together with `permissionDecision: "allow"`, which auto approves the rewritten command and so would skip the user's own permission prompts for installs and builds, or `"ask"`, which prompts on every rewritten call. Its behaviour without a decision is NOT STATED, and verifying it needs a live session (not zero cost). Security ranks above convenience, so the runner stays opt in per command.
