# Statusline data sources

Every number the Kilamu HUD shows, where it comes from, and how far to trust it (directive §14). The table is generated from `src/observability/hud/sources.ts`; a test fails when the two differ.

**Labels**
- **MEASURED**: Kilamu observed or computed it itself (git, session telemetry, its execution database).
- **PLATFORM_REPORTED**: Claude Code's own value from the statusline input, shown as given. Some of it is an estimate by Claude Code (cost is shown with `~`).
- A metric whose source is absent is **UNAVAILABLE**: the HUD hides it, or shows `n/a` in the `full` preset. It never substitutes an estimate.

Statusline input fields follow code.claude.com/docs/en/statusline (checked 2026-11-30, Claude Code 2.1.332). Session telemetry is described in [SESSION_TELEMETRY.md](SESSION_TELEMETRY.md).

<!-- BEGIN METRIC SOURCES (generated) -->
| Metric | Shown as | Source | Label | Notes |
|---|---|---|---|---|
| Kilamu Code version | `[KILAMU vX]` | `.claude-plugin/plugin.json` `version` of the installed plugin | MEASURED | Never Claude Code's version. |
| Claude Code version | `CC vX` | statusline `version` | PLATFORM_REPORTED |  |
| Git branch, changed files, ahead/behind | `branch:x* ↑1 ↓2` | `git status --porcelain=v2 --branch --untracked-files=no`, cached `hud.gitTtlSec`; outside initialised projects only `.git/HEAD` is read | MEASURED | Untracked files are not counted. Outside initialised projects only the branch is shown (no git process runs there). Hidden outside a repository. |
| Linked worktree | `wt:x` | statusline `workspace.git_worktree` | PLATFORM_REPORTED | Only in a linked worktree. |
| Model | `Model: x` | statusline `model.display_name` (else `model.id`) | PLATFORM_REPORTED | The main session's model; subagent models are listed separately when observed. |
| Reasoning effort | `effort:x` | statusline `effort.level` | PLATFORM_REPORTED | Absent when the model has no effort setting (`effort:n/a` in full). |
| Extended thinking | `thinking:on` | statusline `thinking.enabled` | PLATFORM_REPORTED |  |
| Fast mode | `fast:on` | statusline `fast_mode` | PLATFORM_REPORTED | Shown only when on. |
| Context used | `ctx:[…]25% 50K/200K` | statusline `context_window.used_percentage`, `context_window_size`, `current_usage` | PLATFORM_REPORTED | Null before the first response and right after /compact. |
| Latest request tokens | `in: out: cache-read: cache-write:` | statusline `context_window.current_usage.*` | PLATFORM_REPORTED | The latest API request, not session totals. |
| 5-hour / 7-day usage and reset | `5h:[…]36%(2h25m)` | statusline `rate_limits.five_hour\|seven_day.used_percentage`, `resets_at` | PLATFORM_REPORTED | Claude.ai subscribers only, after the first response; each window can be absent. Never estimated. |
| Spend limit | `spend:[…]x%` | statusline `rate_limits.spend_limit` | PLATFORM_REPORTED | Behind a Claude apps gateway with a spend limit only. |
| Session duration | `session:8h14m` | statusline `cost.total_duration_ms` | PLATFORM_REPORTED |  |
| API time, lines changed | `API: +a/-r` | statusline `cost.total_api_duration_ms`, `total_lines_added\|removed` | PLATFORM_REPORTED |  |
| Session cost | `~$0.42` | statusline `cost.total_cost_usd` | PLATFORM_REPORTED | Claude Code's client-side estimate at list price, shown with `~`; not an invoice. Resets on /clear. |
| Prompt cache hit ratio | `cache:91%` | statusline `prompt_cache.hit_ratio`, `warm` | PLATFORM_REPORTED | Main conversation only, after its first response (Claude Code 2.1.251+). |
| Tool calls (ok / failed) | `🔧213 fail:6` | session telemetry: `PostToolUse`/`PostToolUseFailure` by `tool_use_id` | MEASURED | Initialised projects with telemetry on; main thread and subagents. |
| Skills used | `SKL:4` | session telemetry: Skill tool calls and slash-command expansions | MEASURED | Distinct skills. |
| MCP servers used | `MCP:3` | session telemetry: `mcp__<server>__<tool>` calls | MEASURED | Servers actually called; configured servers are not observable. |
| Active / spawned subagents | `🤖1 SUB:5` | session telemetry: `SubagentStart`/`SubagentStop` by `agent_id` | MEASURED | 🤖 = running now, SUB = spawned this session. |
| Teammates | `TEAM:1/2` | session telemetry: `teammate_name` in `TaskCreated`/`TeammateIdle` | MEASURED | Active / seen. Shown only once a teammate was observed; team creation itself has no hook. |
| Kilamu hooks triggered | `HOOK:8/14` | session telemetry: Kilamu hook executions | MEASURED | Distinct Kilamu hooks that ran / hooks enabled by the current config (opt-in hooks count only when on). Other plugins' hooks are not observable. |
| Kilamu execution progress | `exec: TASK:2/4 AGT:1 blocked:1` | `.kilamu/state/execution.db` (active execution) | MEASURED | TASK = verified / total; AGT = Kilamu tasks running now. |
| Execution budget left | `budget:64%` | statusline token deltas since the execution started | MEASURED | Only while an execution is active. Restarts from the next sample if telemetry.db is reset (best-effort). |
<!-- END METRIC SOURCES -->

## What is not shown, and why
- **Configured or available MCP servers, and all installed skills.** No supported API exposes them; the HUD counts only what was used.
- **Per-agent token usage and subagent models from the statusline.** Claude Code does not expose per-agent tokens; a subagent's model is recorded only when the Agent tool reported it.
- **Native team creation.** No hook announces it; teammates are counted once they appear in task events.
- **Hooks of other plugins or settings.** Only Kilamu's own hooks are observable to Kilamu.
- **Context or usage forecasts.** Nothing is extrapolated.
