import { closeSync, openSync, readFileSync, statSync, writeSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { collectFromPayload, hookExecution, mcpParts, toolClass } from '../../../src/observability/session-telemetry/collector.ts';
import { openTelemetryDb } from '../../../src/observability/session-telemetry/db.ts';
import { observeHook, type TelemetryContext } from '../../../src/observability/session-telemetry/observe.ts';
import { TelemetryValidationError, validateEvent, type TelemetryEvent } from '../../../src/observability/session-telemetry/schema.ts';
import { KILAMU_HOOK_IDS, MAX_EVENTS_PER_SESSION, PRUNE_INTERVAL_MS, TelemetryStore } from '../../../src/observability/session-telemetry/store.ts';
import type { Runtime } from '../../../src/runtime.ts';
import { tempProject } from '../../helpers/tmp.ts';

const REPO = resolve(import.meta.dirname, '..', '..', '..');

let rt: Runtime;
let cleanup: () => void;
let store: TelemetryStore;
let tdb: ReturnType<typeof openTelemetryDb>;
let ctx: TelemetryContext;
let n = 0;

// One project per file (creating the durable execution DB is fsync-bound); a fresh telemetry DB per test.
beforeAll(() => {
  ({ rt, cleanup } = tempProject('kilamu-tel-'));
});
afterAll(() => cleanup());
beforeEach(() => {
  ctx = { paths: { ...rt.paths, telemetryDbFile: join(rt.paths.stateDir, `telemetry-${++n}.db`) }, config: structuredClone(rt.config), log: rt.log };
  tdb = openTelemetryDb(ctx.paths);
  store = new TelemetryStore(tdb);
});
afterEach(() => tdb.close());

const tool = (id: string, name = 'Bash', extra: Record<string, unknown> = {}) => ({
  session_id: 's1', hook_event_name: 'PostToolUse', tool_name: name, tool_use_id: id, tool_input: {}, tool_response: {}, duration_ms: 40, ...extra,
});
const failure = (id: string, name = 'Bash', extra: Record<string, unknown> = {}) => ({
  session_id: 's1', hook_event_name: 'PostToolUseFailure', tool_name: name, tool_use_id: id, tool_input: {}, error: 'exit 1', ...extra,
});
const rec = (p: Record<string, unknown>, fallback?: string) => store.recordAll(collectFromPayload(p, fallback));

describe('collector', () => {
  it('classifies tools and splits MCP names', () => {
    expect(toolClass('mcp__github__list_prs')).toBe('mcp');
    expect(toolClass('Skill')).toBe('skill');
    expect(toolClass('Agent')).toBe('agent');
    expect(toolClass('Read')).toBe('builtin');
    expect(mcpParts('mcp__plugin_x_db__query', {})).toEqual({ server: 'plugin_x_db', tool: 'query' });
    expect(mcpParts('mcp__db__query', { mcp_server: { name: 'database' } })).toEqual({ server: 'database', tool: 'query' });
    expect(mcpParts('Bash', {})).toBeNull();
  });

  it('ignores payloads without a valid session id and unknown events', () => {
    expect(collectFromPayload({ ...tool('a'), session_id: '../etc' })).toEqual([]);
    expect(collectFromPayload({ ...tool('a'), session_id: undefined })).toEqual([]);
    expect(collectFromPayload({ session_id: 's1', hook_event_name: 'Notification', message: 'x' })).toEqual([]);
  });

  it('never copies tool inputs or outputs, and redacts error text', () => {
    const secret = 'sk-ant-' + 'a'.repeat(40);
    const events = collectFromPayload(failure('t1', 'Bash', { tool_input: { command: `curl -H "x-api-key: ${secret}"` }, error: `auth failed for ${secret}` }));
    const json = JSON.stringify(events);
    expect(json).not.toContain(secret);
    expect(json).not.toContain('curl');
    expect(events[0]!.data.error).toMatch(/REDACTED/);
  });

  it('strips control characters, C1 controls and bidi overrides from identifiers', () => {
    const [e] = collectFromPayload(tool('t1', 'Bash\u001b[31m\nX'));
    expect(e!.data.tool).toBe('Bash [31m X');
    const [f] = collectFromPayload(tool('t2', 'mcp__a\u009b31m__b\u202eevil'));
    expect(String(f!.data.tool)).not.toMatch(/[\u0080-\u009f\u202e]/);
  });

  it('redacts a secret even when it straddles the summary cut', () => {
    const secret = 'sk-ant-' + 'b'.repeat(60);
    const [e] = collectFromPayload(failure('t1', 'Bash', { error: `${'x'.repeat(150)} ${secret}` }));
    expect(String(e!.data.error)).not.toContain('bbbbbbbb');
  });
});

describe('schema validation', () => {
  const ok = (): TelemetryEvent => hookExecution('s1', 'session-start', true, 5)!;
  it('accepts a well-formed event', () => {
    expect(() => validateEvent(ok())).not.toThrow();
  });
  it.each([
    ['bad session', { sessionId: 'a b' }],
    ['bad category', { category: 'nope' }],
    ['bad event name', { event: 'Tool Done' }],
    ['bad status', { status: 'weird' }],
    ['negative duration', { durationMs: -1 }],
    ['non-scalar data', { data: { x: { y: 1 } } }],
  ])('rejects %s', (_label, patch) => {
    expect(() => validateEvent({ ...ok(), ...(patch as Partial<TelemetryEvent>) })).toThrow(TelemetryValidationError);
  });
  it('rejects a terminal state through the state op', () => {
    const e = ok();
    e.resources = [{ kind: 'teammate', id: 'a', name: 'a', op: 'state', state: 'completed' }];
    expect(() => validateEvent(e)).toThrow(TelemetryValidationError);
  });
});

describe('TelemetryStore counters', () => {
  it('counts tool calls once per tool_use_id, with success/failure split and distinct names', () => {
    rec(tool('t1'));
    rec(tool('t2', 'Read'));
    rec(failure('t3'));
    const s = store.snapshot('s1');
    expect(s.tools).toMatchObject({ calls: 3, ok: 2, failed: 1, unique: 2, avgDurationMs: 40 });
    expect(s.tools.top[0]).toEqual({ name: 'Bash', calls: 2, failed: 1 });
  });

  it('ignores duplicate deliveries of the same tool call', () => {
    expect(rec(tool('t1'))).toBe(1);
    expect(rec(tool('t1'))).toBe(0);
    expect(rec(tool('t1'))).toBe(0);
    expect(store.snapshot('s1').tools.calls).toBe(1);
    expect(store.snapshot('s1').session!.events).toBe(1);
  });

  it('counts a call reported as success then failure once, as failed', () => {
    rec(tool('t1'));
    rec(failure('t1'));
    rec(failure('t1'));
    expect(store.snapshot('s1').tools).toMatchObject({ calls: 1, ok: 0, failed: 1 });
  });

  it('counts tool calls without a tool_use_id (not deduplicated)', () => {
    rec({ ...tool('x'), tool_use_id: undefined });
    rec({ ...tool('x'), tool_use_id: undefined });
    expect(store.snapshot('s1').tools.calls).toBe(2);
  });

  it('tracks skills from the Skill tool and from slash-command expansions', () => {
    rec(tool('t1', 'Skill', { tool_input: { skill: 'kilamu-code:orchestrate' } }));
    rec(tool('t2', 'Skill', { tool_input: { skill: 'kilamu-code:orchestrate' } }));
    rec({ session_id: 's1', hook_event_name: 'UserPromptExpansion', expansion_type: 'slash_command', command_name: 'kilamu-code:hud', prompt_id: 'p1' });
    rec({ session_id: 's1', hook_event_name: 'UserPromptExpansion', expansion_type: 'slash_command', command_name: 'kilamu-code:hud', prompt_id: 'p1' }); // duplicate
    rec({ session_id: 's1', hook_event_name: 'UserPromptExpansion', expansion_type: 'mcp_prompt', command_name: 'x' });
    const s = store.snapshot('s1');
    expect(s.skills).toMatchObject({ unique: 2, calls: 3, last: 'kilamu-code:hud' });
    expect(s.tools.calls).toBe(2); // the expansion is not a tool call
  });

  it('tracks MCP servers, tools, calls and errors separately from availability', () => {
    rec(tool('m1', 'mcp__github__list_prs'));
    rec(tool('m2', 'mcp__github__get_pr'));
    rec(failure('m3', 'mcp__db__query', { mcp_server: { name: 'db', source: 'project' } }));
    const s = store.snapshot('s1');
    expect(s.mcp).toEqual({ servers: 2, tools: 3, calls: 3, failed: 1, lastServer: 'db' });
    expect(s.tools.calls).toBe(3);
  });

  it('tracks the subagent lifecycle by agent_id, including out-of-order delivery', () => {
    rec({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore' });
    rec({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'a2', agent_type: 'kilamu-code:developer' });
    rec({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'a2', agent_type: 'kilamu-code:developer' }); // duplicate
    rec({ session_id: 's1', hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'Explore' });
    // a3's stop arrives before its start (async hooks): it must still end up completed, counted once
    rec({ session_id: 's1', hook_event_name: 'SubagentStop', agent_id: 'a3', agent_type: 'Plan' });
    rec({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'a3', agent_type: 'Plan' });
    const s = store.snapshot('s1').subagents;
    expect(s).toMatchObject({ total: 3, active: 1, completed: 2, failed: 0 });
    expect(s.recent.find((r) => r.id === 'a2')).toMatchObject({ type: 'kilamu-code:developer', state: 'running', endedAt: null });
  });

  it('attaches the resolved model to an existing subagent only (never creates one)', () => {
    rec({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore' });
    rec(tool('t1', 'Agent', { tool_input: { subagent_type: 'Explore' }, tool_response: { agentId: 'a1', resolvedModel: 'claude-haiku-5-5' } }));
    rec(tool('t2', 'Agent', { tool_input: { subagent_type: 'Plan' }, tool_response: { agentId: 'zz', resolvedModel: 'claude-opus-5-5' } }));
    const s = store.snapshot('s1').subagents;
    expect(s.total).toBe(1);
    expect(s.recent[0]!.model).toBe('claude-haiku-5-5');
  });

  it('tracks native tasks, teammates and team names', () => {
    rec({ session_id: 's1', hook_event_name: 'TaskCreated', task_id: '1', task_subject: 'Build API', teammate_name: 'backend', team_name: 'auth' });
    rec({ session_id: 's1', hook_event_name: 'TaskCreated', task_id: '2', task_subject: 'Write tests', teammate_name: 'qa' });
    rec({ session_id: 's1', hook_event_name: 'TeammateIdle', teammate_name: 'qa' });
    rec({ session_id: 's1', hook_event_name: 'TaskCompleted', task_id: '1', task_subject: 'Build API', teammate_name: 'backend', team_name: 'auth' }, 'TaskCompleted');
    const s = store.snapshot('s1');
    expect(s.tasks).toMatchObject({ total: 2, active: 1, completed: 1 });
    expect(s.teammates).toMatchObject({ total: 2, active: 1, idle: 1, teams: 1 });
    expect(s.teammates.recent.find((t) => t.name === 'backend')!.team).toBe('auth');
  });

  it('scopes task ids to their team (ids restart per task list)', () => {
    rec({ session_id: 's1', hook_event_name: 'TaskCreated', task_id: '1', task_subject: 'a', team_name: 'teamA' });
    rec({ session_id: 's1', hook_event_name: 'TaskCreated', task_id: '1', task_subject: 'b', team_name: 'teamB' });
    rec({ session_id: 's1', hook_event_name: 'TaskCompleted', task_id: '1', task_subject: 'b', team_name: 'teamB' });
    expect(store.snapshot('s1').tasks).toMatchObject({ total: 2, active: 1, completed: 1 });
  });

  it('keeps very long team and task ids within the id limit (the batch, with its hook count, stays valid)', () => {
    rec({ session_id: 's1', hook_event_name: 'TaskCreated', task_id: '9'.repeat(150), task_subject: 'a', team_name: 't'.repeat(150) });
    expect(store.snapshot('s1').tasks.total).toBe(1);
  });

  it('does not flip an idle teammate back to active on a task completion', () => {
    rec({ session_id: 's1', hook_event_name: 'TaskCreated', task_id: '1', task_subject: 'a', teammate_name: 'qa' });
    rec({ session_id: 's1', hook_event_name: 'TeammateIdle', teammate_name: 'qa' });
    rec({ session_id: 's1', hook_event_name: 'TaskCompleted', task_id: '1', task_subject: 'a', teammate_name: 'qa' });
    expect(store.snapshot('s1').teammates).toMatchObject({ active: 0, idle: 1 });
  });

  it('reports no duration (not 0) when a stop was processed before its start', () => {
    const t0 = '2026-11-30T10:00:00.000Z';
    store.recordAll(collectFromPayload({ session_id: 's1', hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'X' }, undefined, t0));
    store.recordAll(collectFromPayload({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'X' }, undefined, '2026-11-30T10:00:01.000Z'));
    expect(store.snapshot('s1').subagents.recent[0]!.durationMs).toBeNull();
  });

  it('tracks Kilamu hook executions and failures against the registered set', () => {
    store.record(hookExecution('s1', 'session-start', true, 12)!);
    store.record(hookExecution('s1', 'telemetry:PostToolUse', true, 3)!);
    store.record(hookExecution('s1', 'telemetry:PostToolUse', true, 3)!);
    store.record(hookExecution('s1', 'pre-compact', false, 1)!);
    const h = store.snapshot('s1').hooks;
    expect(h).toMatchObject({ unique: 3, calls: 4, failed: 1, registered: KILAMU_HOOK_IDS.length });
  });

  it('tracks session starts, resumes, compactions and end', () => {
    rec({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup' });
    rec({ session_id: 's1', hook_event_name: 'PostCompact', trigger: 'auto' });
    rec({ session_id: 's1', hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });
    expect(store.snapshot('s1').session).toMatchObject({ starts: 1, resumes: 0, compactions: 1, endReason: 'prompt_input_exit' });
    rec({ session_id: 's1', hook_event_name: 'SessionStart', source: 'resume' });
    expect(store.snapshot('s1').session).toMatchObject({ starts: 1, resumes: 1, endedAt: null, endReason: null });
  });
});

describe('session isolation, resume and retention', () => {
  it('never mixes counters across sessions', () => {
    rec(tool('t1'));
    rec({ ...tool('t1'), session_id: 's2' }); // same tool_use_id in another session is a different call
    rec({ ...tool('t2'), session_id: 's2' });
    rec({ session_id: 's2', hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore' });
    expect(store.snapshot('s1').tools.calls).toBe(1);
    expect(store.snapshot('s1').subagents.total).toBe(0);
    expect(store.snapshot('s2').tools.calls).toBe(2);
    expect(store.snapshot('s2').subagents.total).toBe(1);
    expect(store.snapshot('never-seen').session).toBeNull();
    expect(store.snapshot('never-seen').tools.calls).toBe(0);
  });

  it('restores a resumed session from durable state (a new process sees the same counters)', () => {
    rec(tool('t1'));
    rec(tool('t2'));
    const db2 = openTelemetryDb(ctx.paths); // a second process's connection
    const again = new TelemetryStore(db2);
    rec({ session_id: 's1', hook_event_name: 'SessionStart', source: 'resume' });
    again.recordAll(collectFromPayload(tool('t3')));
    expect(again.snapshot('s1').tools.calls).toBe(3);
    db2.close();
  });

  it('prunes idle sessions after the retention period and keeps active ones', () => {
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    store.recordAll(collectFromPayload(tool('t1'), undefined, old));
    rec({ ...tool('t2'), session_id: 's2' });
    expect(store.prune(30)).toEqual({ sessions: 1, events: 1 });
    expect(store.hasSession('s1')).toBe(false);
    expect(store.snapshot('s2').tools.calls).toBe(1);
  });

  it('caps the ledger per session without changing counters', () => {
    const insert = tdb.prepare("INSERT INTO telemetry_events(session_id, dedup_key, at, source, category, event, status) VALUES('s1', ?, ?, 'kilamu', 'hook', 'hook_executed', 'ok')");
    const now = new Date().toISOString();
    tdb.exec('BEGIN');
    for (let i = 0; i < MAX_EVENTS_PER_SESSION + 5; i++) insert.run(`k${i}`, now);
    tdb.exec('COMMIT');
    rec(tool('t1'));
    tdb.prepare("UPDATE telemetry_sessions SET events = ? WHERE session_id = 's1'").run(MAX_EVENTS_PER_SESSION + 6);
    expect(store.prune(30).events).toBe(6);
    expect(store.snapshot('s1').tools.calls).toBe(1);
  });

  it('retention keeps usage samples of active sessions, even old ones, and drops idle sessions\' samples', () => {
    const now = Date.now();
    const old = new Date(now - 40 * 86_400_000).toISOString();
    const ins = tdb.prepare("INSERT INTO usage_samples(session_id, source, label, input_tokens, recorded_at) VALUES(?, 'statusline', 'MEASURED', 1, ?)");
    ins.run('active', old); // base sample of a long-running execution
    ins.run('active', new Date(now).toISOString());
    ins.run('idle', old);
    store.recordAll(collectFromPayload({ ...tool('t1'), session_id: 'active' }));
    store.recordAll(collectFromPayload({ ...tool('t2'), session_id: 'idle' }, undefined, old));
    store.prune(30, now);
    const left = tdb.prepare('SELECT session_id, COUNT(*) AS n FROM usage_samples GROUP BY session_id').all() as Array<{ session_id: string; n: number }>;
    expect(left).toEqual([{ session_id: 'active', n: 2 }]);
  });

  it('prunes at most once per interval', () => {
    const now = Date.now();
    expect(store.pruneIfDue(30, now)).toEqual({ sessions: 0, events: 0 });
    expect(store.pruneIfDue(30, now + 1_000)).toBeNull();
    expect(store.pruneIfDue(30, now + PRUNE_INTERVAL_MS + 1)).not.toBeNull();
  });

  it('resets one session only', () => {
    rec(tool('t1'));
    rec({ ...tool('t1'), session_id: 's2' });
    expect(store.resetSession('s1')).toBe(1);
    expect(store.snapshot('s1').tools.calls).toBe(0);
    expect(store.snapshot('s2').tools.calls).toBe(1);
  });

  it('returns recent events oldest first, never with tool input', () => {
    rec(tool('t1', 'Bash', { tool_input: { command: 'rm -rf /tmp/x' } }));
    rec(failure('t2'));
    const ev = store.recentEvents('s1', 10);
    expect(ev.map((e) => e.event)).toEqual(['tool_completed', 'tool_failed']);
    expect(JSON.stringify(ev)).not.toContain('rm -rf');
  });
});

describe('observeHook', () => {
  it('records nothing when telemetry is disabled', () => {
    ctx.config.telemetry.enabled = false;
    observeHook(ctx, 'session-start', { session_id: 's1', source: 'startup' }, true, 5, { platform: true, fallbackEvent: 'SessionStart' });
    expect(store.hasSession('s1')).toBe(false);
  });

  it('ignores hook ids Kilamu does not register', () => {
    observeHook(ctx, 'telemetry:Notification', { session_id: 's1' }, true, 1);
    expect(store.hasSession('s1')).toBe(false);
  });

  it('quarantines a telemetry DB corrupted past its header and starts fresh', () => {
    observeHook(ctx, 'session-start', { session_id: 's1', source: 'startup' }, true, 5, { platform: true, fallbackEvent: 'SessionStart' });
    tdb.close();
    const file = ctx.paths.telemetryDbFile;
    const size = statSync(file).size;
    const fd = openSync(file, 'r+');
    const junk = Buffer.alloc(Math.max(4096, size - 4096), 0x5a);
    writeSync(fd, junk, 0, junk.length, 4096); // keep page 1 (header), destroy the rest
    closeSync(fd);
    observeHook(ctx, 'session-start', { session_id: 's2', source: 'startup' }, true, 5, { platform: true, fallbackEvent: 'SessionStart' });
    tdb = openTelemetryDb(ctx.paths);
    store = new TelemetryStore(tdb);
    expect(store.hasSession('s2')).toBe(true);
    expect(readdirSync(rt.paths.stateDir).some((f) => f.startsWith(`telemetry-${n}.db.corrupt-`))).toBe(true);
  });

  it('records the platform event and the hook execution', () => {
    observeHook(ctx, 'session-start', { session_id: 's1', source: 'startup' }, true, 5, { platform: true, fallbackEvent: 'SessionStart' });
    const s = store.snapshot('s1');
    expect(s.session!.starts).toBe(1);
    expect(s.hooks).toMatchObject({ unique: 1, calls: 1, last: 'session-start' });
  });
});

describe('telemetry database', () => {
  it('is a separate file from the execution database, and the execution schema has no telemetry tables', () => {
    expect(rt.paths.telemetryDbFile).toBe(join(rt.paths.stateDir, 'telemetry.db'));
    expect(rt.paths.telemetryDbFile).not.toBe(rt.paths.dbFile);
    const t = (db: typeof tdb) => (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'telemetry_%'").all() as Array<{ name: string }>).map((r) => r.name).sort();
    expect(t(tdb)).toEqual(['telemetry_events', 'telemetry_resources', 'telemetry_sessions']);
    expect(t(rt.db)).toEqual([]);
    expect((tdb.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous).toBe(0);
    expect((rt.db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous).toBe(1);
  });
});

describe('hook registration', () => {
  it('KILAMU_HOOK_IDS matches the handlers in hooks/hooks.json', () => {
    const cfg = JSON.parse(readFileSync(join(REPO, 'hooks', 'hooks.json'), 'utf8')) as { hooks: Record<string, Array<{ hooks: Array<{ command: string; async?: boolean }> }>> };
    const ids: string[] = [];
    for (const [event, groups] of Object.entries(cfg.hooks)) {
      for (const g of groups) {
        for (const h of g.hooks) {
          const sub = / hook ([a-z-]+)$/.exec(h.command)?.[1];
          if (sub) ids.push(sub);
          else if (h.command.includes('telemetry.sh')) {
            expect(h.async).toBe(true); // runs on every tool call: must never delay the session
            ids.push(`telemetry:${event}`);
          } else if (h.command.includes('post-tool-use.sh')) ids.push('post-tool-use');
          else if (h.command.includes('track-read.sh')) ids.push('track-read');
          else if (h.command.includes('adopted-pretool.sh')) ids.push('adopted-pretool');
          else if (h.command.includes('guard.sh')) ids.push('guard');
          else if (h.command.includes('preflight.sh')) ids.push('preflight');
          else throw new Error(`unmapped hook command ${h.command}`);
        }
      }
    }
    expect([...ids].sort()).toEqual([...KILAMU_HOOK_IDS].sort());
  });
});
