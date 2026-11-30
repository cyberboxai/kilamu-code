import { newId, nowIso } from '../../core/ids.ts';
import { oneLine, redact } from '../../core/redact.ts';
import { SESSION_ID, type ResourceUpdate, type Scalar, type TelemetryCategory, type TelemetryEvent } from './schema.ts';

/**
 * Hook payload → telemetry events (docs/SESSION_TELEMETRY.md, docs/STATUSLINE_DATA_SOURCES.md).
 *
 * Only documented Claude Code hook fields are read (code.claude.com/docs/en/hooks, checked 2026-11-30
 * against Claude Code 2.1.332). Tool inputs and outputs are never copied: a tool event keeps the tool
 * name, its correlation id, the agent it ran in and its duration. The Skill tool's input field
 * (`skill`) is not in the hooks reference; it was confirmed from Claude Code transcripts.
 */

type Payload = Record<string, unknown>;

const obj = (v: unknown): Payload => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Payload) : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * C1 controls (U+009B opens an escape sequence on its own) and bidirectional overrides, which oneLine
 * keeps; these names end up on the user's terminal.
 */
const UNSAFE_DISPLAY = /[\u0080-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A control-free, bounded identifier from an untrusted payload field, or null. */
export function ident(v: unknown, max = 128): string | null {
  if (typeof v !== 'string') return null;
  const s = oneLine(v.slice(0, max * 4), max * 4).replace(UNSAFE_DISPLAY, ' ').trim().slice(0, max);
  return s.length > 0 ? s : null;
}

/** Redacted one-line summary of untrusted free text (error messages, task subjects). Redacted BEFORE it is cut, so a cut cannot split a secret past the patterns. */
function summary(v: unknown, max: number): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const clean = oneLine(redact(v.slice(0, 20_000)).text, 20_000).replace(UNSAFE_DISPLAY, ' ').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : null;
}

const MCP_NAME = /^mcp__(.+?)__(.+)$/;

/** `mcp__<server>__<tool>` → its parts (the payload's `mcp_server.name` wins when present). */
export function mcpParts(toolName: string, payload: Payload): { server: string; tool: string } | null {
  const m = MCP_NAME.exec(toolName);
  if (!m) return null;
  return { server: ident(obj(payload.mcp_server).name) ?? m[1]!, tool: m[2]! };
}

export type ToolClass = 'mcp' | 'skill' | 'agent' | 'builtin';

export function toolClass(toolName: string): ToolClass {
  if (toolName.startsWith('mcp__')) return 'mcp';
  if (toolName === 'Skill') return 'skill';
  if (toolName === 'Agent' || toolName === 'Task') return 'agent';
  return 'builtin';
}

interface Base {
  sessionId: string;
  at: string;
  agentId: string | null;
}

function event(b: Base, category: TelemetryCategory, name: string, fields: Partial<TelemetryEvent> & Pick<TelemetryEvent, 'status'>): TelemetryEvent {
  return {
    sessionId: b.sessionId,
    dedupKey: fields.dedupKey ?? `evt:${newId('t')}`,
    at: b.at,
    source: 'claude-code',
    category,
    event: name,
    agentId: b.agentId,
    durationMs: null,
    data: {},
    resources: [],
    ...fields,
  };
}

function toolEvents(b: Base, p: Payload, failed: boolean): TelemetryEvent[] {
  const name = ident(p.tool_name);
  const useId = ident(p.tool_use_id, 200);
  if (!name) return [];
  const durationMs = num(p.duration_ms);
  const cls = toolClass(name);
  const ok = !failed;
  const resources: ResourceUpdate[] = [{ kind: 'tool', id: name, name, op: 'call', ok, durationMs }];
  const data: Record<string, Scalar> = { tool: name, class: cls };
  let category: TelemetryCategory = 'tool';
  if (cls === 'mcp') {
    const parts = mcpParts(name, p);
    if (parts) {
      category = 'mcp';
      resources.push({ kind: 'mcp_server', id: parts.server, name: parts.server, op: 'call', ok, durationMs });
      resources.push({ kind: 'mcp_tool', id: name, name: parts.tool, op: 'call', ok, durationMs, meta: { server: parts.server } });
      data.server = parts.server;
    }
  } else if (cls === 'skill') {
    const skill = ident(obj(p.tool_input).skill);
    if (skill) {
      category = 'skill';
      resources.push({ kind: 'skill', id: skill, name: skill, op: 'call', ok, durationMs, meta: { origin: 'model' } });
      data.skill = skill;
    }
  } else if (cls === 'agent' && !failed) {
    // The Agent tool reports the model the subagent resolved to. Attached only to a subagent row that
    // SubagentStart already created (`meta` never creates one): the two ids are not documented as equal.
    const resp = obj(p.tool_response);
    const agentId = ident(resp.agentId);
    const model = ident(resp.resolvedModel);
    const type = ident(obj(p.tool_input).subagent_type);
    if (type) data.agentType = type;
    if (agentId && model) resources.push({ kind: 'subagent', id: agentId, name: type ?? 'subagent', op: 'meta', meta: { model } });
  }
  if (failed) {
    const err = summary(p.error, 160);
    if (err) data.error = err;
    if (p.is_interrupt === true) data.interrupted = true;
  }
  return [event(b, category, failed ? 'tool_failed' : 'tool_completed', {
    status: failed ? 'failed' : 'ok',
    // Without a tool_use_id the call is still counted, just not deduplicated.
    ...(useId ? { dedupKey: `tool:${useId}` } : {}),
    durationMs,
    data,
    resources,
  })];
}

/** Events for one Claude Code hook payload. Unknown events and unusable payloads yield none. */
export function collectFromPayload(payload: Payload, fallbackEvent?: string, at: string = nowIso()): TelemetryEvent[] {
  const sessionId = typeof payload.session_id === 'string' && SESSION_ID.test(payload.session_id) ? payload.session_id : null;
  if (!sessionId) return [];
  const hookEvent = ident(payload.hook_event_name, 64) ?? fallbackEvent ?? '';
  const b: Base = { sessionId, at, agentId: ident(payload.agent_id, 200) };
  switch (hookEvent) {
    case 'PostToolUse':
      return toolEvents(b, payload, false);
    case 'PostToolUseFailure':
      return toolEvents(b, payload, true);
    case 'SubagentStart':
    case 'SubagentStop': {
      const id = ident(payload.agent_id, 200);
      if (!id) return [];
      const type = ident(payload.agent_type) ?? 'subagent';
      const start = hookEvent === 'SubagentStart';
      return [event(b, 'subagent', start ? 'subagent_started' : 'subagent_stopped', {
        status: start ? 'running' : 'completed',
        dedupKey: `subagent:${start ? 'start' : 'stop'}:${id}`,
        data: { agentType: type },
        resources: [{ kind: 'subagent', id, name: type, op: start ? 'start' : 'end', ok: true }],
      })];
    }
    case 'TaskCreated':
    case 'TaskCompleted': {
      const taskId = ident(payload.task_id, 64);
      if (!taskId) return [];
      const created = hookEvent === 'TaskCreated';
      const subject = summary(payload.task_subject, 120) ?? taskId;
      const teammate = ident(payload.teammate_name);
      const team = ident(payload.team_name, 64);
      // Task ids restart per task list, so a task is identified within its team's list.
      const scoped = `${team ?? '-'}:${taskId}`;
      const resources: ResourceUpdate[] = [{ kind: 'task', id: scoped, name: subject, op: created ? 'start' : 'end', ok: true }];
      // Creating a task makes its teammate active; completing one says nothing about the teammate's next state.
      if (teammate) resources.push({ kind: 'teammate', id: teammate, name: teammate, ...(created ? { op: 'state' as const, state: 'active' } : { op: 'meta' as const }), ...(team ? { meta: { team } } : {}) });
      if (team) resources.push({ kind: 'team', id: team, name: team, op: 'state', state: 'active' });
      return [event(b, 'task', created ? 'task_created' : 'task_completed', {
        status: created ? 'running' : 'completed',
        dedupKey: `task:${created ? 'created' : 'completed'}:${scoped}`,
        data: { taskId, ...(teammate ? { teammate } : {}), ...(team ? { team } : {}) },
        resources,
      })];
    }
    case 'TeammateIdle': {
      const teammate = ident(payload.teammate_name);
      if (!teammate) return [];
      const team = ident(payload.team_name);
      const resources: ResourceUpdate[] = [{ kind: 'teammate', id: teammate, name: teammate, op: 'state', state: 'idle', ...(team ? { meta: { team } } : {}) }];
      if (team) resources.push({ kind: 'team', id: team, name: team, op: 'state', state: 'active' });
      return [event(b, 'team', 'teammate_idle', { status: 'idle', data: { teammate }, resources })];
    }
    case 'UserPromptExpansion': {
      if (payload.expansion_type !== 'slash_command') return [];
      const command = ident(payload.command_name);
      if (!command) return [];
      const promptId = ident(payload.prompt_id, 64);
      return [event(b, 'skill', 'skill_invoked', {
        status: 'ok',
        ...(promptId ? { dedupKey: `expansion:${promptId}:${command}` } : {}),
        data: { skill: command, origin: 'slash' },
        resources: [{ kind: 'skill', id: command, name: command, op: 'call', ok: true, meta: { origin: 'slash' } }],
      })];
    }
    case 'SessionStart': {
      const source = ident(payload.source, 32) ?? 'startup';
      return [event(b, 'session', 'session_started', {
        status: 'info',
        data: { source },
        session: { started: source === 'startup' ? 'startup' : source === 'resume' ? 'resume' : 'other' },
      })];
    }
    case 'SessionEnd': {
      const reason = ident(payload.reason, 32) ?? 'other';
      return [event(b, 'session', 'session_ended', { status: 'info', data: { reason }, session: { ended: reason } })];
    }
    case 'PostCompact': {
      const trigger = ident(payload.trigger, 16) ?? 'unknown';
      return [event(b, 'context', 'compaction_completed', { status: 'info', data: { trigger }, session: { compacted: true } })];
    }
    default:
      return [];
  }
}

/** One execution of a Kilamu-owned hook (hook ids: see KILAMU_HOOK_IDS in store.ts). */
export function hookExecution(sessionId: string, hookId: string, ok: boolean, durationMs: number | null, at: string = nowIso()): TelemetryEvent | null {
  if (!SESSION_ID.test(sessionId)) return null;
  return {
    sessionId,
    dedupKey: `evt:${newId('h')}`,
    at,
    source: 'kilamu',
    category: 'hook',
    event: ok ? 'hook_executed' : 'hook_failed',
    status: ok ? 'ok' : 'failed',
    agentId: null,
    durationMs,
    data: { hook: hookId },
    resources: [{ kind: 'hook', id: hookId, name: hookId, op: 'call', ok, durationMs }],
  };
}
