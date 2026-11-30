/**
 * Session telemetry event model (docs/SESSION_TELEMETRY.md).
 *
 * One event is one observed occurrence (a tool call finished, a subagent started, a Kilamu hook ran).
 * `dedupKey` is the lifecycle correlation id: two deliveries of the same occurrence carry the same key
 * (for example `tool:<tool_use_id>`), and the store records the first and ignores the rest. Events
 * without a platform correlation id get a unique key and are never deduplicated.
 *
 * Each event updates zero or more resources (the materialized per-session counters the HUD reads):
 *  - `call`  one invocation of the resource (calls +1, failures +1 when failed, duration accumulated)
 *  - `start` the resource became active (state `running`, unless it already ended)
 *  - `end`   the resource finished (state `completed` or `failed`, `ended_at` set)
 *  - `state` a non-terminal state change (for example a teammate going `idle`)
 *  - `meta`  merge facts into an EXISTING resource only (never creates one, never counts)
 */

export const TELEMETRY_CATEGORIES = [
  'session', 'task', 'skill', 'mcp', 'tool', 'agent', 'subagent', 'team', 'hook',
  'context', 'memory', 'cost', 'verification', 'recovery', 'error',
] as const;
export type TelemetryCategory = (typeof TELEMETRY_CATEGORIES)[number];

export const RESOURCE_KINDS = ['tool', 'skill', 'mcp_server', 'mcp_tool', 'subagent', 'teammate', 'team', 'task', 'hook'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const EVENT_STATUSES = ['ok', 'failed', 'running', 'completed', 'idle', 'info'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export type ResourceOp = 'call' | 'start' | 'end' | 'state' | 'meta';

export interface ResourceUpdate {
  kind: ResourceKind;
  id: string;
  name: string;
  op: ResourceOp;
  /** For `call` and `end`: did it succeed. */
  ok?: boolean;
  /** For `state`: the new non-terminal state. */
  state?: string;
  durationMs?: number | null;
  /** Small scalar facts merged into the resource (for example the model a subagent resolved to). */
  meta?: Record<string, string | number | boolean>;
}

export type Scalar = string | number | boolean | null;

export interface TelemetryEvent {
  sessionId: string;
  dedupKey: string;
  /** ISO-8601 timestamp. */
  at: string;
  /** `claude-code`: observed through a Claude Code hook. `kilamu`: emitted by Kilamu itself. */
  source: 'claude-code' | 'kilamu';
  category: TelemetryCategory;
  /** snake_case event name, for example `tool_completed`. */
  event: string;
  status: EventStatus;
  agentId: string | null;
  durationMs: number | null;
  /** Small, already redacted scalar facts. Never tool inputs or outputs. */
  data: Record<string, Scalar>;
  resources: ResourceUpdate[];
  /** Session-row effects (starts, resumes, compactions, end). */
  session?: { started?: 'startup' | 'resume' | 'other'; compacted?: boolean; ended?: string };
}

export const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const EVENT_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_ID = 200;
const MAX_DATA_KEYS = 16;
const MAX_DATA_STRING = 300;

export class TelemetryValidationError extends Error {}

function fail(msg: string): never {
  throw new TelemetryValidationError(msg);
}

function boundedString(v: unknown, what: string, max = MAX_ID): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) fail(`${what} must be a non-empty string of at most ${max} chars`);
  return v;
}

/**
 * Runtime validation at the store boundary: the collector builds events from untrusted hook payloads,
 * so the store re-checks every field before anything is written.
 */
export function validateEvent(e: TelemetryEvent): TelemetryEvent {
  if (!SESSION_ID.test(e.sessionId)) fail('sessionId is not a valid session id');
  boundedString(e.dedupKey, 'dedupKey', 300);
  if (Number.isNaN(Date.parse(e.at))) fail('at must be an ISO timestamp');
  if (e.source !== 'claude-code' && e.source !== 'kilamu') fail('source invalid');
  if (!(TELEMETRY_CATEGORIES as readonly string[]).includes(e.category)) fail(`category invalid: ${String(e.category).slice(0, 40)}`);
  if (!EVENT_NAME.test(e.event)) fail('event must be snake_case');
  if (!(EVENT_STATUSES as readonly string[]).includes(e.status)) fail('status invalid');
  if (e.agentId !== null) boundedString(e.agentId, 'agentId');
  if (e.durationMs !== null && !(Number.isFinite(e.durationMs) && e.durationMs >= 0)) fail('durationMs must be a non-negative number');
  const keys = Object.keys(e.data);
  if (keys.length > MAX_DATA_KEYS) fail('data has too many keys');
  for (const k of keys) {
    const v = e.data[k];
    if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) fail(`data.${k} must be a scalar`);
    if (typeof v === 'string' && v.length > MAX_DATA_STRING) fail(`data.${k} is too long`);
  }
  for (const r of e.resources) {
    if (!(RESOURCE_KINDS as readonly string[]).includes(r.kind)) fail('resource kind invalid');
    boundedString(r.id, 'resource id');
    boundedString(r.name, 'resource name');
    if (!['call', 'start', 'end', 'state', 'meta'].includes(r.op)) fail('resource op invalid');
    if (r.op === 'state' && (typeof r.state !== 'string' || r.state.length > 32 || ['completed', 'failed'].includes(r.state))) {
      fail('state op needs a non-terminal state');
    }
    if (r.durationMs !== undefined && r.durationMs !== null && !(Number.isFinite(r.durationMs) && r.durationMs >= 0)) fail('resource durationMs invalid');
    for (const v of Object.values(r.meta ?? {})) {
      if (typeof v === 'string' && v.length > MAX_DATA_STRING) fail('resource meta value too long');
    }
  }
  return e;
}
