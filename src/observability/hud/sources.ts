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
  { metric: 'Kilamu Code version', shown: '[KILAMU vX]', source: '`.claude-plugin/plugin.json` `version` of the installed plugin', label: 'MEASURED', notes: 'Never Claude Code\'s version.' },
  { metric: 'Claude Code version', shown: 'CC vX', source: 'statusline `version`', label: 'PLATFORM_REPORTED', notes: '' },
  { metric: 'Git branch, changed files, ahead/behind', shown: 'branch:x* ↑1 ↓2', source: '`git status --porcelain=v2 --branch --untracked-files=no`, cached `hud.gitTtlSec`; outside initialised projects only `.git/HEAD` is read', label: 'MEASURED', notes: 'Untracked files are not counted. Outside initialised projects only the branch is shown (no git process runs there). Hidden outside a repository.' },
  { metric: 'Linked worktree', shown: 'wt:x', source: 'statusline `workspace.git_worktree`', label: 'PLATFORM_REPORTED', notes: 'Only in a linked worktree.' },
  { metric: 'Model', shown: 'Model: x', source: 'statusline `model.display_name` (else `model.id`)', label: 'PLATFORM_REPORTED', notes: 'The main session\'s model; subagent models are listed separately when observed.' },
  { metric: 'Reasoning effort', shown: 'effort:x', source: 'statusline `effort.level`', label: 'PLATFORM_REPORTED', notes: 'Absent when the model has no effort setting (`effort:n/a` in full).' },
  { metric: 'Extended thinking', shown: 'thinking:on', source: 'statusline `thinking.enabled`', label: 'PLATFORM_REPORTED', notes: '' },
  { metric: 'Fast mode', shown: 'fast:on', source: 'statusline `fast_mode`', label: 'PLATFORM_REPORTED', notes: 'Shown only when on.' },
  { metric: 'Context used', shown: 'ctx:[…]25% 50K/200K', source: 'statusline `context_window.used_percentage`, `context_window_size`, `current_usage`', label: 'PLATFORM_REPORTED', notes: 'Null before the first response and right after /compact.' },
  { metric: 'Latest request tokens', shown: 'in: out: cache-read: cache-write:', source: 'statusline `context_window.current_usage.*`', label: 'PLATFORM_REPORTED', notes: 'The latest API request, not session totals.' },
  { metric: '5-hour / 7-day usage and reset', shown: '5h:[…]36%(2h25m)', source: 'statusline `rate_limits.five_hour|seven_day.used_percentage`, `resets_at`', label: 'PLATFORM_REPORTED', notes: 'Claude.ai subscribers only, after the first response; each window can be absent. Never estimated.' },
  { metric: 'Spend limit', shown: 'spend:[…]x%', source: 'statusline `rate_limits.spend_limit`', label: 'PLATFORM_REPORTED', notes: 'Behind a Claude apps gateway with a spend limit only.' },
  { metric: 'Session duration', shown: 'session:8h14m', source: 'statusline `cost.total_duration_ms`', label: 'PLATFORM_REPORTED', notes: '' },
  { metric: 'API time, lines changed', shown: 'API: +a/-r', source: 'statusline `cost.total_api_duration_ms`, `total_lines_added|removed`', label: 'PLATFORM_REPORTED', notes: '' },
  { metric: 'Session cost', shown: '~$0.42', source: 'statusline `cost.total_cost_usd`', label: 'PLATFORM_REPORTED', notes: 'Claude Code\'s client-side estimate at list price, shown with `~`; not an invoice. Resets on /clear.' },
  { metric: 'Prompt cache hit ratio', shown: 'cache:91%', source: 'statusline `prompt_cache.hit_ratio`, `warm`', label: 'PLATFORM_REPORTED', notes: 'Main conversation only, after its first response (Claude Code 2.1.251+).' },
  { metric: 'Tool calls (ok / failed)', shown: '🔧213 fail:6', source: 'session telemetry: `PostToolUse`/`PostToolUseFailure` by `tool_use_id`', label: 'MEASURED', notes: 'Initialised projects with telemetry on; main thread and subagents.' },
  { metric: 'Skills used', shown: 'SKL:4', source: 'session telemetry: Skill tool calls and slash-command expansions', label: 'MEASURED', notes: 'Distinct skills.' },
  { metric: 'MCP servers used', shown: 'MCP:3', source: 'session telemetry: `mcp__<server>__<tool>` calls', label: 'MEASURED', notes: 'Servers actually called; configured servers are not observable.' },
  { metric: 'Active / spawned subagents', shown: '🤖1 SUB:5', source: 'session telemetry: `SubagentStart`/`SubagentStop` by `agent_id`', label: 'MEASURED', notes: '🤖 = running now, SUB = spawned this session.' },
  { metric: 'Teammates', shown: 'TEAM:1/2', source: 'session telemetry: `teammate_name` in `TaskCreated`/`TeammateIdle`', label: 'MEASURED', notes: 'Active / seen. Shown only once a teammate was observed; team creation itself has no hook.' },
  { metric: 'Kilamu hooks triggered', shown: 'HOOK:8/14', source: 'session telemetry: Kilamu hook executions', label: 'MEASURED', notes: 'Distinct Kilamu hooks that ran / hooks enabled by the current config (opt-in hooks count only when on). Other plugins\' hooks are not observable.' },
  { metric: 'Kilamu execution progress', shown: 'exec: TASK:2/4 AGT:1 blocked:1', source: '`.kilamu/state/execution.db` (active execution)', label: 'MEASURED', notes: 'TASK = verified / total; AGT = Kilamu tasks running now.' },
  { metric: 'Execution budget left', shown: 'budget:64%', source: 'statusline token deltas since the execution started', label: 'MEASURED', notes: 'Only while an execution is active. Restarts from the next sample if telemetry.db is reset (best-effort).' },
];

/** The Markdown table in docs/STATUSLINE_DATA_SOURCES.md (between its BEGIN/END markers). */
export function renderSourcesTable(): string {
  const cell = (s: string) => s.replaceAll('|', '\\|');
  const rows = METRIC_SOURCES.map((m) => `| ${cell(m.metric)} | \`${cell(m.shown)}\` | ${cell(m.source)} | ${m.label} | ${cell(m.notes)} |`);
  return ['| Metric | Shown as | Source | Label | Notes |', '|---|---|---|---|---|', ...rows].join('\n');
}
