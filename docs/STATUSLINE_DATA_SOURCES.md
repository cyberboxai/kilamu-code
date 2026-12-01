# Statusline data sources

Every number the Kilamu HUD shows, where it comes from, and how far to trust it (directive §14). The table is generated from `src/observability/hud/sources.ts`; a test fails when the two differ.

**Labels**
- **MEASURED**: Kilamu observed or computed it itself (git, session telemetry, its execution database).
- **PLATFORM_REPORTED**: Claude Code's own value from the statusline input, shown as given. Some of it is an estimate by Claude Code (cost is shown with `~`).
- A metric whose source is absent is **UNAVAILABLE**: the statusline shows `?` in its place (`n/a` for the usage limits and outside a git repository). It never substitutes an estimate.

Statusline input fields follow code.claude.com/docs/en/statusline (checked 2026-11-30, Claude Code 2.1.332). Session telemetry is described in [SESSION_TELEMETRY.md](SESSION_TELEMETRY.md).

<!-- BEGIN METRIC SOURCES (generated) -->
| Metric | Shown as | Source | Label | Notes |
|---|---|---|---|---|
| Kilamu Code version | `[KILAMU vX]` | `.claude-plugin/plugin.json` `version` of the installed plugin | MEASURED | Never Claude Code's version. `v?` when the manifest is unreadable. |
| Git branch and state | `branch:main +2 !3 ?1 ↑1 ↓1 =1 $1` | `git status --porcelain=v2 --branch --show-stash --untracked-files=normal`, cached `hud.gitTtlSec`; outside initialised projects only `.git/HEAD` is read | MEASURED | Legend in HUD.md. `✓` = clean and in sync; `@sha` = detached; `n/a` = not a repository (or git failed). Outside initialised projects only the branch is shown (no git process runs there). A new untracked directory counts once. |
| Model | `Model: x` | statusline `model.display_name` (else `model.id`) | PLATFORM_REPORTED | The main session's model. |
| Reasoning effort | `effort:x` | statusline `effort.level` | PLATFORM_REPORTED | `effort:?` when the model has no effort setting. |
| Extended thinking | `thinking:on` | statusline `thinking.enabled` | PLATFORM_REPORTED |  |
| 5-hour / 7-day usage and reset | `5h:[…]49%(9m)` | statusline `rate_limits.five_hour\|seven_day.used_percentage`, `resets_at` | PLATFORM_REPORTED | Claude.ai subscribers only, after the first response; each window can be absent (`n/a`). Never estimated. |
| Session duration | `session:3h46m` | statusline `cost.total_duration_ms` | PLATFORM_REPORTED |  |
| Context used | `ctx:[…]38% 380K/1.0M` | statusline `context_window.used_percentage`, `context_window_size`, `current_usage` | PLATFORM_REPORTED | Used = input + cache write + cache read of the latest request. `ctx:?` before the first response and right after /compact. |
| Session cost | `~$0.42` | statusline `cost.total_cost_usd` | PLATFORM_REPORTED | Claude Code's client-side estimate at list price, shown with `~`; not an invoice. Resets on /clear. |
| Cache read share | `cache:99%` | statusline `context_window.current_usage`: `cache_read_input_tokens` / (`input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens`) | PLATFORM_REPORTED | Computed by Kilamu from Claude Code's token counts for the latest request (not a session total). |
| Tool calls and failures | `🔧235 fail:2` | session telemetry: `PostToolUse`/`PostToolUseFailure` by `tool_use_id` | MEASURED | Initialised projects with telemetry on; main thread and subagents. `?` elsewhere. |
| Skill invocations | `SKL:1` | session telemetry: Skill tool calls and slash-command expansions | MEASURED | Every invocation counts. |
| MCP tool calls | `MCP:0` | session telemetry: `mcp__<server>__<tool>` calls | MEASURED |  |
| Running / spawned subagents | `🤖0 SUB:0` | session telemetry: `SubagentStart`/`SubagentStop` by `agent_id` | MEASURED | 🤖 = running now, SUB = spawned this session. |
| Teammates | `TEAM:1/2` | session telemetry: `teammate_name` in `TaskCreated`/`TeammateIdle` | MEASURED | Active / seen, after HOOK. Shown only once a teammate was observed; team creation itself has no hook. |
| Kilamu execution progress | `exec: TASK:2/4 AGT:1 blocked:1` | `.kilamu/state/execution.db` (active execution) | MEASURED | Its own line, only while an execution exists. TASK = verified / total; AGT = Kilamu tasks running now. |
| Execution budget left | `budget:64%` | statusline token deltas since the execution started | MEASURED | Only while an execution is active. Restarts from the next sample if telemetry.db is reset (best-effort). |
| Latest request tokens (full preset) | `in: out: cache-read: cache-write:` | statusline `context_window.current_usage.*` | PLATFORM_REPORTED | The latest API request, not session totals. |
| API time, lines changed (full preset) | `API: +a/-r` | statusline `cost.total_api_duration_ms`, `total_lines_added\|removed` | PLATFORM_REPORTED |  |
| Kilamu hooks fired | `HOOK:3/12` | session telemetry: Kilamu hook executions | MEASURED | Distinct Kilamu hooks that ran / hooks enabled by the current config (opt-in hooks count only when on). Other plugins' and settings hooks are not observable. |
<!-- END METRIC SOURCES -->

## What is not shown, and why
- **Collected but not on the statusline.** Claude Code's version, the linked worktree, fast mode, the spend limit and the prompt cache warm/cold state. The data is still parsed and stored; `kilamu hud show` displays most of it (without Claude Code's version).
- **Configured or available MCP servers, and all installed skills.** No supported API exposes them; the HUD counts only what was used.
- **Per-agent token usage and subagent models from the statusline.** Claude Code does not expose per-agent tokens; a subagent's model is recorded only when the Agent tool reported it.
- **Native team creation.** No hook announces it; teammates are counted once they appear in task events.
- **Hooks of other plugins or settings.** Only Kilamu's own hooks are observable to Kilamu.
- **Context or usage forecasts.** Nothing is extrapolated.
