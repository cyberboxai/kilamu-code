import type { MetricLabel } from '../../core/types.ts';

/**
 * Telemetry coverage matrix (directive §14): every metric the HUD can show, where it comes from, and
 * how far it can be trusted. docs/STATUSLINE_DATA_SOURCES.md is generated from this table and a test
 * keeps the two in sync.
 */
export interface MetricSource {
  metric: string;
  /** HUD label, e.g. `ctx:`. */
  shown: string;
  source: string;
  label: Exclude<MetricLabel, 'UNAVAILABLE'>;
  /** When it is missing, and other caveats. */
  notes: string;
}

export const METRIC_SOURCES: readonly MetricSource[] = [
  { metric: 'Kilamu Code version', shown: '[KILAMU vX]', source: '`.claude-plugin/plugin.json` `version` of the installed plugin', label: 'MEASURED', notes: 'Never Claude Code\'s version. `v?` when the manifest is unreadable.' },
  { metric: 'Git branch and state', shown: 'branch:main +2 !3 ?1 ↑1 ↓1 =1 $1', source: '`git status --porcelain=v2 --branch --show-stash --untracked-files=normal`, cached `hud.gitTtlSec`; outside initialised projects only `.git/HEAD` is read', label: 'MEASURED', notes: 'Legend in HUD.md. `✓` = clean and in sync; `@sha` = detached; `n/a` = not a repository (or git failed). Outside initialised projects only the branch is shown (no git process runs there). A new untracked directory counts once.' },
  { metric: 'Model', shown: 'Model: x', source: 'statusline `model.display_name` (else `model.id`)', label: 'PLATFORM_REPORTED', notes: 'The main session\'s model.' },
  { metric: 'Reasoning effort', shown: 'effort:x', source: 'statusline `effort.level`', label: 'PLATFORM_REPORTED', notes: '`effort:?` when the model has no effort setting.' },
  { metric: 'Extended thinking', shown: 'thinking:on', source: 'statusline `thinking.enabled`', label: 'PLATFORM_REPORTED', notes: '' },
  { metric: '5-hour / 7-day usage and reset', shown: '5h:[…]49%(9m)', source: 'statusline `rate_limits.five_hour|seven_day.used_percentage`, `resets_at`', label: 'PLATFORM_REPORTED', notes: 'Claude.ai subscribers only, after the first response; each window can be absent (`n/a`). Never estimated.' },
  { metric: 'Session duration', shown: 'session:3h46m', source: 'statusline `cost.total_duration_ms`', label: 'PLATFORM_REPORTED', notes: '' },
  { metric: 'Context used', shown: 'ctx:[…]38% 380K/1.0M', source: 'statusline `context_window.used_percentage`, `context_window_size`, `current_usage`', label: 'PLATFORM_REPORTED', notes: 'Used = input + cache write + cache read of the latest request. `ctx:?` before the first response and right after /compact.' },
  { metric: 'Session cost', shown: '~$0.42', source: 'statusline `cost.total_cost_usd`', label: 'PLATFORM_REPORTED', notes: 'Claude Code\'s client-side estimate at list price, shown with `~`; not an invoice. Resets on /clear.' },
  { metric: 'Cache read share', shown: 'cache:99%', source: 'statusline `context_window.current_usage`: `cache_read_input_tokens` / (`input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens`)', label: 'PLATFORM_REPORTED', notes: 'Computed by Kilamu from Claude Code\'s token counts for the latest request (not a session total).' },
  { metric: 'Tool calls and failures', shown: '🔧235 fail:2', source: 'session telemetry: `PostToolUse`/`PostToolUseFailure` by `tool_use_id`', label: 'MEASURED', notes: 'Initialised projects with telemetry on; main thread and subagents. `?` elsewhere.' },
  { metric: 'Skill invocations', shown: 'SKL:1', source: 'session telemetry: Skill tool calls and slash-command expansions', label: 'MEASURED', notes: 'Every invocation counts.' },
  { metric: 'MCP tool calls', shown: 'MCP:0', source: 'session telemetry: `mcp__<server>__<tool>` calls', label: 'MEASURED', notes: '' },
  { metric: 'Running / spawned subagents', shown: '🤖0 SUB:0', source: 'session telemetry: `SubagentStart`/`SubagentStop` by `agent_id`', label: 'MEASURED', notes: '🤖 = running now, SUB = spawned this session.' },
  { metric: 'Teammates', shown: 'TEAM:1/2', source: 'session telemetry: `teammate_name` in `TaskCreated`/`TeammateIdle`', label: 'MEASURED', notes: 'Active / seen, after HOOK. Shown only once a teammate was observed; team creation itself has no hook.' },
  { metric: 'Kilamu execution progress', shown: 'exec: TASK:2/4 AGT:1 blocked:1', source: '`.kilamu/state/execution.db` (active execution)', label: 'MEASURED', notes: 'Its own line, only while an execution exists. TASK = verified / total; AGT = Kilamu tasks running now.' },
  { metric: 'Execution budget left', shown: 'budget:64%', source: 'statusline token deltas since the execution started', label: 'MEASURED', notes: 'Only while an execution is active. Restarts from the next sample if telemetry.db is reset (best-effort).' },
  { metric: 'Latest request tokens (full preset)', shown: 'in: out: cache-read: cache-write:', source: 'statusline `context_window.current_usage.*`', label: 'PLATFORM_REPORTED', notes: 'The latest API request, not session totals.' },
  { metric: 'API time, lines changed (full preset)', shown: 'API: +a/-r', source: 'statusline `cost.total_api_duration_ms`, `total_lines_added|removed`', label: 'PLATFORM_REPORTED', notes: '' },
  { metric: 'Kilamu hooks fired', shown: 'HOOK:3/12', source: 'session telemetry: Kilamu hook executions', label: 'MEASURED', notes: 'Distinct Kilamu hooks that ran / hooks enabled by the current config (opt-in hooks count only when on). Other plugins\' and settings hooks are not observable.' },
];

/** The Markdown table in docs/STATUSLINE_DATA_SOURCES.md (between its BEGIN/END markers). */
export function renderSourcesTable(): string {
  const cell = (s: string) => s.replaceAll('|', '\\|');
  const rows = METRIC_SOURCES.map((m) => `| ${cell(m.metric)} | \`${cell(m.shown)}\` | ${cell(m.source)} | ${m.label} | ${cell(m.notes)} |`);
  return ['| Metric | Shown as | Source | Label | Notes |', '|---|---|---|---|---|', ...rows].join('\n');
}
