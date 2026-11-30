import { describe, expect, it } from 'vitest';
import { GLYPHS } from '../../../src/observability/hud/theme.ts';
import type { RecentEvent } from '../../../src/observability/session-telemetry/store.ts';
import { fromKilamuEvent, fromTelemetry, safe, type LogEntry } from '../../../src/observability/terminal-logger/entries.ts';
import { filterByVerbosity, groupEntries, renderLog, type RenderLogOptions } from '../../../src/observability/terminal-logger/render.ts';

const T0 = Date.parse('2026-11-30T16:31:00Z');
let n = 0;
const tel = (event: string, data: Record<string, unknown> = {}, offsetMs = 0, extra: Partial<RecentEvent> = {}): RecentEvent => ({
  id: ++n, at: new Date(T0 + offsetMs).toISOString(), source: 'claude-code', category: 'tool', event, status: 'ok', agentId: null, durationMs: null, data, ...extra,
});
const entries = (evs: RecentEvent[]) => evs.map(fromTelemetry).filter((e): e is LogEntry => e !== null);
const opts = (over: Partial<RenderLogOptions> = {}): RenderLogOptions => ({
  verbosity: 'normal', color: false, timestamps: true, groupRepeated: true, glyphs: GLYPHS.ascii, width: null,
  clock: (iso) => new Date(iso).toISOString().slice(11, 19), ...over,
});

describe('entries', () => {
  it('maps telemetry events to tagged lines with the right verbosity', () => {
    const [tool, fail, mcp, skill, agent, compaction, hook] = entries([
      tel('tool_completed', { tool: 'Bash', class: 'builtin' }, 0, { durationMs: 40 }),
      tel('tool_failed', { tool: 'Bash', class: 'builtin', error: 'exit 1' }),
      tel('tool_completed', { tool: 'mcp__db__query', class: 'mcp', server: 'db' }),
      tel('tool_completed', { tool: 'Skill', class: 'skill', skill: 'kilamu-code:orchestrate' }),
      tel('subagent_started', { agentType: 'Explore' }),
      tel('compaction_completed', { trigger: 'auto' }),
      tel('hook_executed', { hook: 'session-start' }),
    ]);
    expect(tool).toMatchObject({ tag: 'TOOLS', level: 'verbose', text: 'Bash completed (40 ms)' });
    expect(fail).toMatchObject({ tag: 'TOOLS', level: 'normal', text: 'Bash failed: exit 1', tone: 'warn' });
    expect(mcp).toMatchObject({ tag: 'MCP', text: 'db: query completed' });
    expect(skill).toMatchObject({ tag: 'SKILL', level: 'normal', text: 'kilamu-code:orchestrate completed' });
    expect(agent).toMatchObject({ tag: 'AGENT', level: 'normal', text: 'Explore started' });
    expect(compaction!.level).toBe('quiet');
    expect(hook!.level).toBe('debug');
  });

  it('maps Kilamu orchestration events, verification included', () => {
    const plan = fromKilamuEvent({ id: 1, at: new Date(T0).toISOString(), level: 'info', type: 'plan.created', taskId: null, data: { mode: 'SUBAGENT', tasks: 5, budget: 400000 } });
    const ok = fromKilamuEvent({ id: 2, at: new Date(T0).toISOString(), level: 'info', type: 'task.verified', taskId: 'T3', data: { verdict: 'VERIFIED' } });
    const bad = fromKilamuEvent({ id: 3, at: new Date(T0).toISOString(), level: 'info', type: 'task.verified', taskId: 'T4', data: { verdict: 'FAILED' } });
    expect(plan).toMatchObject({ tag: 'PLANNER', level: 'quiet', text: 'execution planned: 5 task(s), mode SUBAGENT, budget 400000 tokens (ESTIMATED)' });
    expect(ok).toMatchObject({ tag: 'VERIFY', text: 'T3: VERIFIED', tone: 'good' });
    expect(bad).toMatchObject({ tag: 'VERIFY', text: 'T4: FAILED', tone: 'bad' });
  });

  it('redacts secrets and strips control sequences from any displayed text', () => {
    const secret = 'ghp_' + 'a'.repeat(36);
    expect(safe(`token ${secret}`)).not.toContain(secret);
    expect(safe('a\u001b[31mb\nc\u009bd\u202ee')).not.toMatch(/[\u0000-\u001f\u0080-\u009f\u202e]/);
    const [e] = entries([tel('tool_failed', { tool: 'Bash', error: `fatal: ${secret}` })]);
    expect(e!.text).not.toContain(secret);
  });
});

describe('verbosity and grouping', () => {
  const run = entries([
    tel('session_started', { source: 'startup' }, 0),
    tel('tool_completed', { tool: 'Bash' }, 1_000),
    tel('tool_completed', { tool: 'Read' }, 2_000),
    tel('tool_failed', { tool: 'Bash', error: 'exit 2' }, 3_000),
    tel('tool_completed', { tool: 'Bash' }, 4_000),
    tel('subagent_started', { agentType: 'Explore' }, 5_000),
    tel('hook_executed', { hook: 'telemetry:PostToolUse' }, 6_000),
  ]);

  it('quiet shows only major lifecycle events', () => {
    expect(filterByVerbosity(run, 'quiet').map((e) => e.tag)).toEqual(['SESSION']);
  });

  it('normal shows failures and agents but not each successful tool call', () => {
    const lines = renderLog(run, opts());
    expect(lines).toEqual([
      '[16:31:00] [SESSION] started (startup)',
      '[16:31:03] [TOOLS] Bash failed: exit 2',
      '[16:31:05] [AGENT] Explore started',
    ]);
  });

  it('verbose groups runs of successful tool calls, and keeps each failure on its own line', () => {
    const lines = renderLog(run, opts({ verbosity: 'verbose' }));
    expect(lines).toEqual([
      '[16:31:00] [SESSION] started (startup)',
      '[16:31:02] [TOOLS] 2 tool calls: Bash 1, Read 1',
      '[16:31:03] [TOOLS] Bash failed: exit 2',
      '[16:31:04] [TOOLS] Bash completed',
      '[16:31:05] [AGENT] Explore started',
    ]);
    expect(lines.some((l) => l.includes('telemetry:PostToolUse'))).toBe(false);
  });

  it('debug shows every event, ungrouped, with its id', () => {
    const lines = renderLog(run, opts({ verbosity: 'debug' }));
    expect(lines).toHaveLength(7);
    expect(lines.at(-1)).toMatch(/\[HOOK\] telemetry:PostToolUse ran \{t:\d+\}$/);
  });

  it('does not group across the time window or across tags', () => {
    const spread = entries([tel('tool_completed', { tool: 'Bash' }, 0), tel('tool_completed', { tool: 'Bash' }, 60_000), tel('tool_completed', { tool: 'mcp__x__y', server: 'x' }, 61_000)]);
    expect(groupEntries(spread)).toHaveLength(3);
  });

  it('renders without timestamps or colour, and with colour when asked', () => {
    expect(renderLog(run, opts({ timestamps: false }))[0]).toBe('[SESSION] started (startup)');
    expect(renderLog(run, opts({ color: true }))[0]).toContain('\u001b[');
    expect(renderLog(run, opts()).join('\n')).not.toContain('\u001b');
  });

  it('cuts words longer than a line instead of overflowing', () => {
    const long = entries([tel('tool_failed', { tool: 'Bash', error: `cannot open ${'x'.repeat(120)}` })]);
    for (const l of renderLog(long, opts({ width: 40 }))) expect(l.length).toBeLessThanOrEqual(40);
  });

  it('wraps long lines with a hanging indent within the width', () => {
    const long = entries([tel('tool_failed', { tool: 'Bash', error: 'word '.repeat(30) })]);
    const lines = renderLog(long, opts({ width: 50 }));
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(50);
    expect(lines[1]!.startsWith(' ')).toBe(true);
  });
});
