import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runScript } from '../helpers/launcher.ts';

const REPO = resolve(import.meta.dirname, '..', '..');
const BIN = join(REPO, 'bin', 'kilamu');
const GATE = join(REPO, 'hooks', 'telemetry.sh');
let root: string;

const env = () => ({ ...process.env, KILAMU_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, CLAUDE_ENV_FILE: '', KILAMU_SESSION_ID: '' });
const k = (args: string[], stdin?: string) => runScript(BIN, args, { cwd: root, input: stdin, encoding: 'utf8', timeout: 60_000, env: env() });
const gate = (payload: object) => runScript(GATE, [], { cwd: root, input: JSON.stringify(payload), encoding: 'utf8', timeout: 60_000, env: env() });
const snapshot = (session = 's1') => (JSON.parse(k(['telemetry', 'show', '--session', session, '--json']).stdout) as { snapshot: Record<string, Record<string, unknown>> }).snapshot;
const tool = (id: string, name = 'Bash') => ({ session_id: 's1', cwd: root, hook_event_name: 'PostToolUse', tool_name: name, tool_use_id: id, tool_input: { command: 'echo hi' }, tool_response: { stdout: 'hi' } });

/** The project's telemetry failure log lines (empty when every hook recorded). */
const telemetryFailures = () => {
  const dir = join(root, '.kilamu', 'logs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n')).filter((l) => /telemetry\.failed|hook\.failed/.test(l));
};

/** Run the gate asynchronously, as Claude Code does for `async: true` hooks fired in parallel. */
function gateAsync(payload: object): Promise<number> {
  return new Promise((done, fail) => {
    const cmd = process.platform === 'win32' ? 'sh' : GATE;
    const args = process.platform === 'win32' ? [GATE.replace(/\\/g, '/')] : [];
    const child = spawn(cmd, args, { cwd: root, env: env(), stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', fail);
    child.on('close', (code) => done(code ?? -1));
    child.stdin.end(JSON.stringify(payload));
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-tel-e2e-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('session telemetry hook (end to end)', { timeout: 180_000 }, () => {
  it('is a silent no-op in a project without Kilamu state and creates nothing', () => {
    const r = gate(tool('t1'));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(existsSync(join(root, '.kilamu'))).toBe(false);
  });

  it('records tool calls, subagents and Kilamu hook executions, silently', () => {
    expect(k(['init']).status).toBe(0);
    for (const p of [
      tool('t1'), tool('t1'), tool('t2', 'Read'),
      { session_id: 's1', cwd: root, hook_event_name: 'PostToolUseFailure', tool_name: 'mcp__db__query', tool_use_id: 't3', tool_input: {}, error: 'timeout' },
      { session_id: 's1', cwd: root, hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore' },
    ]) {
      const r = gate(p);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('');
    }
    const s = snapshot();
    expect(s.tools).toMatchObject({ calls: 3, ok: 2, failed: 1, unique: 3 });
    expect(s.mcp).toMatchObject({ servers: 1, calls: 1, failed: 1 });
    expect(s.subagents).toMatchObject({ total: 1, active: 1 });
    // 5 telemetry hook runs reached Node (the duplicate t1 delivery still ran the hook)
    expect(s.hooks).toMatchObject({ calls: 5, failed: 0 });
  });

  it('records the SessionStart platform event through the existing session-start hook', () => {
    expect(k(['init']).status).toBe(0);
    const r = k(['hook', 'session-start'], JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: 'SessionStart', source: 'startup' }));
    expect(r.status).toBe(0);
    const s = snapshot();
    expect(s.session).toMatchObject({ starts: 1 });
    expect(s.hooks).toMatchObject({ unique: 1, last: 'session-start' });
  });

  it('respects telemetry.enabled = false', () => {
    expect(k(['init']).status).toBe(0);
    expect(k(['config', 'set', 'telemetry.enabled', 'false']).status).toBe(0);
    expect(gate(tool('t1')).status).toBe(0);
    const out = JSON.parse(k(['telemetry', 'show', '--session', 's1', '--json']).stdout) as { enabled: boolean; snapshot: { tools: { calls: number } } };
    expect(out.enabled).toBe(false);
    expect(out.snapshot.tools.calls).toBe(0);
  });

  it('keeps exact counts under concurrent hook processes with duplicate deliveries', async () => {
    expect(k(['init']).status).toBe(0);
    const payloads = [];
    for (let i = 0; i < 6; i++) payloads.push(tool(`c${i}`), tool(`c${i}`)); // every call delivered twice
    for (let i = 0; i < 2; i++) payloads.push({ ...tool(`x${i}`), session_id: 's2' });
    const codes = await Promise.all(payloads.map(gateAsync));
    expect(codes.every((c) => c === 0)).toBe(true);
    expect(telemetryFailures()).toEqual([]);
    expect(snapshot('s1').tools).toMatchObject({ calls: 6, unique: 1 });
    expect(snapshot('s2').tools).toMatchObject({ calls: 2 });
  });

  it('telemetry reset needs --yes and clears only that session', () => {
    expect(k(['init']).status).toBe(0);
    gate(tool('t1'));
    gate({ ...tool('t1'), session_id: 's2' });
    expect(k(['telemetry', 'reset', '--session', 's1']).stdout).toMatch(/--yes/);
    expect((snapshot().tools as { calls: number }).calls).toBe(1);
    expect(k(['telemetry', 'reset', '--session', 's1', '--yes']).status).toBe(0);
    expect((snapshot().tools as { calls: number }).calls).toBe(0);
    expect((snapshot('s2').tools as { calls: number }).calls).toBe(1);
  });
  it('ignores a .kilamu/ that kilamu init did not create for this user (a cloned one passes the shell gate)', () => {
    mkdirSync(join(root, '.kilamu', 'state'), { recursive: true });
    writeFileSync(join(root, '.kilamu', '.trust-token'), 'forged');
    expect(gate(tool('t1')).status).toBe(0);
    expect(existsSync(join(root, '.kilamu', 'state', 'telemetry.db'))).toBe(false);
    expect(existsSync(join(root, '.kilamu', 'logs'))).toBe(false);
  });

  it('records a gated task completion only when the gate lets it through', () => {
    expect(k(['init']).status).toBe(0);
    const plan = { objective: 'Gate', tasks: [{ id: 'G1', title: 'gate', files: ['src/gate.js'], acceptance: [{ kind: 'file_exists', path: 'src/gate.js' }] }] };
    writeFileSync(join(root, '.kilamu/cache/gate.json'), JSON.stringify(plan));
    expect(k(['plan', 'create', '--file', '.kilamu/cache/gate.json']).status).toBe(0);
    const done = JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: 'TaskCompleted', task_id: '1', task_subject: '[kilamu:G1] gate' });
    expect(k(['hook', 'task-completed'], done).status).toBe(2);
    expect(snapshot().tasks).toMatchObject({ completed: 0 });
    expect(k(['task', 'start', 'G1']).status).toBe(0);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/gate.js'), 'export const gate = 1;\n');
    expect(k(['task', 'submit', 'G1', '--summary', 'done']).status).toBe(0);
    expect(k(['verify', 'G1']).status).toBe(0);
    expect(k(['hook', 'task-completed'], done).status).toBe(0);
    expect(snapshot().tasks).toMatchObject({ completed: 1 });
  });

  it('keeps synchronous hook outcomes when telemetry.db is unusable', () => {
    expect(k(['init']).status).toBe(0);
    expect(k(['config', 'set', 'hints.sessionStart', 'true']).status).toBe(0); // off by default
    mkdirSync(join(root, '.kilamu', 'state', 'telemetry.db')); // a directory: every open fails
    const start = k(['hook', 'session-start'], JSON.stringify({ session_id: 's1', cwd: root, source: 'startup' }));
    expect(start.status).toBe(0);
    expect(JSON.parse(start.stdout).hookSpecificOutput.additionalContext).toMatch(/Kilamu/);
    const plan = { objective: 'Gate', tasks: [{ id: 'G1', title: 'gate', files: ['src/gate.js'], acceptance: [{ kind: 'file_exists', path: 'src/gate.js' }] }] };
    writeFileSync(join(root, '.kilamu/cache/gate.json'), JSON.stringify(plan));
    expect(k(['plan', 'create', '--file', '.kilamu/cache/gate.json']).status).toBe(0);
    const blocked = k(['hook', 'task-completed'], JSON.stringify({ session_id: 's1', cwd: root, task_id: '1', task_subject: '[kilamu:G1] gate' }));
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/not VERIFIED/);
    expect(telemetryFailures().some((l) => l.includes('telemetry.failed'))).toBe(true);
  });
});
