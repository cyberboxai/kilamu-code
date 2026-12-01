import { loadSchema, validateAgainst } from '../core/schema.ts';
import type { ExecutionRecord, LabeledValue, TaskRecord } from '../core/types.ts';
import { ROLE_DEFINITIONS } from '../agents/roles.ts';

/**
 * Structured run log (practice 29): one JSON document per execution with its agents, handoffs, tool
 * calls, tokens per agent, time per step and outcome. Emitted as `runLog` by `kilamu report --json`
 * and validated against schemas/run-log.schema.json. Values Kilamu cannot measure are null with a reason.
 */
export interface RunLogStep {
  task_id: string;
  role: string;
  status: string;
  attempts: number;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
}
export interface RunLog {
  schema: 'kilamu.run-log/1';
  execution_id: string;
  objective: string;
  goal: string;
  mode: string;
  status: string;
  started_at: string;
  agents: Array<{ agent: string; role: string; tasks: string[]; tokens: number | null }>;
  tokens_per_agent_note: string;
  handoffs: Array<{ task_id: string; to: string; at: string | null; files_in_scope: string[] }>;
  steps: RunLogStep[];
  tool_calls: { total: number; failed: number; by_tool: Array<{ name: string; calls: number }> } | null;
  tokens: number | null;
  cost_usd: number | null;
  cost_label: string;
  outcome: { total: number; verified: number; cancelled: number; final: string };
}
export interface StepEvent {
  to: string;
  at: string;
}
export interface RunLogInput {
  execution: ExecutionRecord;
  tasks: TaskRecord[];
  /** Status transitions per task id, oldest first. */
  transitions: Record<string, StepEvent[]>;
  toolCalls: { calls: number; failed: number; top?: Array<{ name: string; calls: number }> } | null;
  tokens: LabeledValue;
  costUsd: LabeledValue;
  final: string;
}

export const RUN_LOG_SCHEMA = loadSchema('run-log.schema.json');
const TOKENS_PER_AGENT_NOTE = 'UNAVAILABLE: Claude Code does not expose token usage per subagent; tokens are reported per run.';

export function buildRunLog(i: RunLogInput): RunLog {
  const steps: RunLogStep[] = i.tasks.map((t) => {
    const ev = i.transitions[t.id] ?? [];
    const started = ev.find((e) => e.to === 'RUNNING')?.at ?? null;
    const ended = [...ev].reverse().find((e) => ['VERIFIED', 'BLOCKED', 'CANCELLED', 'FAILED'].includes(e.to))?.at ?? null;
    const duration = started && ended ? Math.max(0, Date.parse(ended) - Date.parse(started)) : null;
    return { task_id: t.id, role: t.role, status: t.status, attempts: t.attempts, started_at: started, ended_at: ended, duration_ms: duration };
  });
  const byAgent = new Map<string, { agent: string; role: string; tasks: string[]; tokens: null }>();
  for (const t of i.tasks) {
    const agent = ROLE_DEFINITIONS[t.role].agentType ?? 'lead (main session)';
    const a = byAgent.get(agent) ?? { agent, role: t.role, tasks: [], tokens: null };
    a.tasks.push(t.id);
    byAgent.set(agent, a);
  }
  return {
    schema: 'kilamu.run-log/1',
    execution_id: i.execution.id,
    objective: i.execution.objective,
    goal: i.execution.goal ?? i.execution.objective,
    mode: i.execution.mode,
    status: i.execution.status,
    started_at: i.execution.createdAt,
    agents: [...byAgent.values()],
    tokens_per_agent_note: TOKENS_PER_AGENT_NOTE,
    handoffs: i.tasks.map((t) => ({
      task_id: t.id,
      to: ROLE_DEFINITIONS[t.role].agentType ?? 'lead (main session)',
      at: steps.find((s) => s.task_id === t.id)?.started_at ?? null,
      files_in_scope: t.files,
    })),
    steps,
    tool_calls: i.toolCalls ? { total: i.toolCalls.calls, failed: i.toolCalls.failed, by_tool: (i.toolCalls.top ?? []).map((x) => ({ name: x.name, calls: x.calls })) } : null,
    tokens: i.tokens.value,
    cost_usd: i.costUsd.value,
    cost_label: i.costUsd.value === null ? `UNAVAILABLE (${i.costUsd.source})` : i.costUsd.label,
    outcome: {
      total: i.tasks.length,
      verified: i.tasks.filter((t) => t.status === 'VERIFIED').length,
      cancelled: i.tasks.filter((t) => t.status === 'CANCELLED').length,
      final: i.final,
    },
  };
}

export function validateRunLog(value: unknown): string[] {
  return validateAgainst(value, RUN_LOG_SCHEMA);
}

export interface RunSummary {
  runs: number;
  tasks: number;
  resolved: number;
  cost_usd: number | null;
  cost_per_task: number | null;
  cost_per_resolved_task: number | null;
  runs_without_cost: number;
}

/**
 * Cost per task and per resolved (VERIFIED) task across run logs (practice 25). Runs whose cost is
 * unknown are counted but excluded from the cost figures, and reported, never guessed.
 */
export function summarizeRunLogs(logs: RunLog[]): RunSummary {
  const priced = logs.filter((l) => l.cost_usd !== null);
  const cost = priced.reduce((s, l) => s + (l.cost_usd ?? 0), 0);
  const tasks = priced.reduce((s, l) => s + l.outcome.total, 0);
  const resolved = priced.reduce((s, l) => s + l.outcome.verified, 0);
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return {
    runs: logs.length,
    tasks: logs.reduce((s, l) => s + l.outcome.total, 0),
    resolved: logs.reduce((s, l) => s + l.outcome.verified, 0),
    cost_usd: priced.length ? round(cost) : null,
    cost_per_task: tasks ? round(cost / tasks) : null,
    cost_per_resolved_task: resolved ? round(cost / resolved) : null,
    runs_without_cost: logs.length - priced.length,
  };
}
