import { oneLine, redact } from '../../core/redact.ts';
import { clipWidth, displaySafe } from '../hud/theme.ts';
import type { RecentEvent } from '../session-telemetry/store.ts';

/**
 * Terminal Intelligence entries (docs/TERMINAL_EXPERIENCE.md). One entry is one human-readable line
 * derived from a structured event, never from parsing other output. Two sources feed it:
 *  - session telemetry (src/observability/session-telemetry): what Claude Code did;
 *  - Kilamu's event log (`events` table): what Kilamu's orchestration did.
 * Counts are never computed here; summaries only count the entries they group.
 */

export const VERBOSITY = ['quiet', 'normal', 'verbose', 'debug'] as const;
export type Verbosity = (typeof VERBOSITY)[number];
export const VERBOSITY_RANK: Record<Verbosity, number> = { quiet: 0, normal: 1, verbose: 2, debug: 3 };

export type EntryTone = 'good' | 'warn' | 'bad' | 'plain' | 'dim' | 'accent';

export interface LogEntry {
  /** Stable id for ordering and `--follow` (`t:<n>` telemetry, `k:<n>` Kilamu events). */
  id: string;
  at: string;
  /** Lowest verbosity that shows it. */
  level: Verbosity;
  /** Short upper-case tag: TOOLS, MCP, SKILL, AGENT, TEAM, TASK, SESSION, COMPACTION, HOOK, PLANNER, VERIFY, EXEC. */
  tag: string;
  text: string;
  tone: EntryTone;
  /** Entries with the same group key in a row may be summarised into one line. */
  group?: { key: string; label: string; failed: boolean };
}

const MAX_TEXT = 160;

/** Untrusted text for display: redacted, one line, without control, C1 or bidi characters, at most `max` cells. */
export function safe(v: unknown, max = MAX_TEXT): string {
  if (v === null || v === undefined) return '';
  const s = displaySafe(oneLine(redact(String(v).slice(0, 4_000)).text, 4_000)).replace(/\s+/g, ' ').trim();
  return clipWidth(s, max, '…');
}

function ms(n: number | null): string {
  if (n === null) return '';
  if (n < 1_000) return ` (${n} ms)`;
  const s = Math.round(n / 1000);
  return s < 60 ? ` (${s}s)` : ` (${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s)`;
}

/** A telemetry ledger event as a log entry; null when it has no human-facing meaning. */
export function fromTelemetry(e: RecentEvent): LogEntry | null {
  const d = e.data;
  const base = { id: `t:${e.id}`, at: e.at };
  const who = e.agentId ? ` [in ${safe(e.agentId, 24)}]` : '';
  switch (e.event) {
    case 'tool_completed':
    case 'tool_failed': {
      const failed = e.event === 'tool_failed';
      const tool = safe(d.tool, 80);
      const server = d.server ? safe(d.server, 40) : null;
      const tag = server ? 'MCP' : d.class === 'skill' ? 'SKILL' : 'TOOLS';
      const label = d.class === 'skill' && d.skill ? safe(d.skill, 60) : server ? `${server}: ${tool.replace(/^mcp__.+?__/, '')}` : tool;
      const text = failed ? `${label} failed${d.error ? `: ${safe(d.error, 120)}` : ''}${who}` : `${label} completed${ms(e.durationMs)}${who}`;
      return {
        ...base, level: failed ? 'normal' : tag === 'SKILL' ? 'normal' : 'verbose', tag, text, tone: failed ? 'warn' : 'plain',
        ...(tag === 'SKILL' ? {} : { group: { key: tag, label: server ?? tool, failed } }),
      };
    }
    case 'skill_invoked':
      return { ...base, level: 'normal', tag: 'SKILL', text: `${safe(d.skill, 60)} invoked (${safe(d.origin, 10) || 'slash'})`, tone: 'accent' };
    case 'subagent_started':
      return { ...base, level: 'normal', tag: 'AGENT', text: `${safe(d.agentType, 60)} started`, tone: 'accent' };
    case 'subagent_stopped':
      return { ...base, level: 'normal', tag: 'AGENT', text: `${safe(d.agentType, 60)} finished`, tone: 'good' };
    case 'task_created':
      return { ...base, level: 'normal', tag: 'TASK', text: `created #${safe(d.taskId, 20)}${d.teammate ? ` for ${safe(d.teammate, 40)}` : ''}${d.team ? ` (team ${safe(d.team, 40)})` : ''}`, tone: 'plain' };
    case 'task_completed':
      return { ...base, level: 'normal', tag: 'TASK', text: `completed #${safe(d.taskId, 20)}${d.teammate ? ` by ${safe(d.teammate, 40)}` : ''}`, tone: 'good' };
    case 'teammate_idle':
      return { ...base, level: 'verbose', tag: 'TEAM', text: `${safe(d.teammate, 40)} is idle`, tone: 'dim' };
    case 'session_started':
      return { ...base, level: 'quiet', tag: 'SESSION', text: `started (${safe(d.source, 16)})`, tone: 'accent' };
    case 'session_ended':
      return { ...base, level: 'quiet', tag: 'SESSION', text: `ended (${safe(d.reason, 24)})`, tone: 'dim' };
    case 'compaction_completed':
      return { ...base, level: 'quiet', tag: 'COMPACTION', text: `context compacted (${safe(d.trigger, 10)}); Kilamu state was checkpointed before it`, tone: 'accent' };
    case 'hook_executed':
      return { ...base, level: 'debug', tag: 'HOOK', text: `${safe(d.hook, 60)} ran${ms(e.durationMs)}`, tone: 'dim' };
    case 'hook_failed':
      return { ...base, level: 'normal', tag: 'HOOK', text: `${safe(d.hook, 60)} failed (see .kilamu/logs)`, tone: 'bad' };
    default:
      return { ...base, level: 'debug', tag: safe(e.category, 12).toUpperCase(), text: safe(e.event, 60), tone: 'dim' };
  }
}

/** A Kilamu event-log row (as returned by EventLog.tail) as a log entry; null when it has no human-facing meaning. */
export function fromKilamuEvent(e: { id: number; at: string; level: string; type: string; taskId: string | null; data: unknown }): LogEntry | null {
  const d = (typeof e.data === 'object' && e.data !== null ? e.data : {}) as Record<string, unknown>;
  const base = { id: `k:${e.id}`, at: e.at };
  const task = e.taskId ? safe(e.taskId, 40) : '';
  switch (e.type) {
    case 'plan.created':
      return { ...base, level: 'quiet', tag: 'PLANNER', text: `execution planned: ${Number(d.tasks) || 0} task(s), mode ${safe(d.mode, 10)}, budget ${Number(d.budget) || 0} tokens (ESTIMATED)`, tone: 'accent' };
    case 'plan.preexisting_changes':
      return { ...base, level: 'normal', tag: 'PLANNER', text: `${Number(d.count) || 0} file(s) already changed before the plan; verification will not credit them`, tone: 'warn' };
    case 'task.started':
      return { ...base, level: 'normal', tag: 'TASK', text: `${task} started${d.owner ? ` by ${safe(d.owner, 40)}` : ''}${Number(d.attempt) > 1 ? ` (attempt ${Number(d.attempt)})` : ''}`, tone: 'plain' };
    case 'task.verified': {
      const verdict = safe(d.verdict, 16);
      const ok = verdict === 'VERIFIED';
      return { ...base, level: 'quiet', tag: 'VERIFY', text: `${task}: ${verdict || 'unknown'}`, tone: ok ? 'good' : 'bad' };
    }
    case 'execution.status': {
      const st = safe(d.status, 16);
      return { ...base, level: 'quiet', tag: 'EXEC', text: `execution ${st}${d.reason ? `: ${safe(d.reason, 100)}` : ''}`, tone: st === 'COMPLETED' ? 'good' : st === 'FAILED' ? 'bad' : 'dim' };
    }
    case 'hook.session_start':
      return { ...base, level: 'verbose', tag: 'SESSION', text: d.hint ? 'Kilamu skill hint injected' : `orientation injected${Number(d.reconciled) ? `, ${Number(d.reconciled)} task(s) reconciled` : ''}`, tone: 'dim' };
    default:
      return { ...base, level: e.level === 'error' ? 'quiet' : e.level === 'warn' ? 'normal' : 'debug', tag: 'KILAMU', text: safe(e.type, 60), tone: e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : 'dim' };
  }
}
