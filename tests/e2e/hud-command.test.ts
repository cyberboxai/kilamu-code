import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userConfigFile } from '../../src/core/config.ts';
import { runScript } from '../helpers/launcher.ts';

const REPO = resolve(import.meta.dirname, '..', '..');
const BIN = join(REPO, 'bin', 'kilamu');
const GATE = join(REPO, 'hooks', 'telemetry.sh');
let root: string;

const env = () => ({ ...process.env, KILAMU_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, CLAUDE_ENV_FILE: '', KILAMU_SESSION_ID: '', NO_COLOR: '1', COLUMNS: '80' });
const k = (args: string[], stdin?: string) => runScript(BIN, args, { cwd: root, input: stdin, encoding: 'utf8', timeout: 60_000, env: env() });
const gate = (p: object) => runScript(GATE, [], { cwd: root, input: JSON.stringify({ session_id: 's1', cwd: root, ...p }), encoding: 'utf8', timeout: 60_000, env: env() });
const statusline = () => k(['statusline'], JSON.stringify({
  session_id: 's1', version: '2.1.332', model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'high' },
  workspace: { project_dir: root, current_dir: root }, context_window: { used_percentage: 25, context_window_size: 200_000 },
  cost: { total_cost_usd: 0.42, total_duration_ms: 600_000 },
}));

/** Run a long-running command for `ms`, then stop it; returns what it printed. */
function runFor(args: string[], ms: number): string {
  const cmd = process.platform === 'win32' ? 'sh' : BIN;
  const argv = process.platform === 'win32' ? [BIN.replace(/\\/g, '/'), ...args] : args;
  return spawnSync(cmd, argv, { cwd: root, encoding: 'utf8', timeout: ms, killSignal: 'SIGINT', env: env() }).stdout ?? '';
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-hudcmd-'));
  rmSync(userConfigFile(), { force: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('kilamu hud (end to end)', { timeout: 240_000 }, () => {
  it('show and log need kilamu init and say so; diagnostics works anyway', () => {
    const r = k(['hud', 'show']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/kilamu init/);
    const d = k(['hud', 'diagnostics']);
    expect(d.status).toBe(0);
    expect(d.stdout).toMatch(/telemetry: project not initialised/);
    expect(existsSync(join(root, '.kilamu'))).toBe(false);
  });

  it('show renders the session from the statusline snapshot and telemetry; log tells the story', () => {
    expect(k(['init']).status).toBe(0);
    expect(k(['hook', 'session-start'], JSON.stringify({ session_id: 's1', cwd: root, source: 'startup' })).status).toBe(0);
    gate({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'a' });
    gate({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'b', error: 'exit 1' });
    gate({ hook_event_name: 'SubagentStart', agent_id: 'g1', agent_type: 'Explore' });
    expect(statusline().status).toBe(0);
    const show = k(['hud', 'show', '--session', 's1']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('Model: Opus 5.5   Effort: HIGH');
    expect(show.stdout).toContain('Tools: 2   Successful: 1   Failed: 1');
    expect(show.stdout).toContain('Explore  running');
    expect(show.stdout).toMatch(/Claude Code data as of \d+s ago/);
    expect(show.stdout).not.toContain('\u001b['); // not a TTY: no colour
    const json = JSON.parse(k(['hud', 'show', '--session', 's1', '--json']).stdout) as { health: { level: string }; sessionId: string };
    expect(json).toMatchObject({ sessionId: 's1', health: { level: 'HEALTHY' } });
    const log = k(['hud', 'log', '--session', 's1']).stdout;
    expect(log).toMatch(/\[SESSION\] started \(startup\)/);
    expect(log).toMatch(/\[TOOLS\] Bash failed: exit 1/);
    expect(log).toMatch(/\[AGENT\] Explore started/);
    expect(k(['hud', 'log', '--session', 's1', '--only', 'AGENT']).stdout.trim().split('\n')).toHaveLength(1);
    expect(k(['hud', 'log', '--session', 's1', '--verbosity', 'debug']).stdout).toMatch(/\[HOOK\] .* ran/);
    expect(k(['hud', 'log', '--verbosity', 'loud']).status).not.toBe(0);
  });

  it('preset and verbosity write project or user config, validated', () => {
    expect(k(['hud', 'preset', 'full']).status).not.toBe(0); // project scope needs init
    expect(k(['hud', 'preset', 'minimal', '--scope', 'user']).status).toBe(0);
    expect((JSON.parse(readFileSync(userConfigFile(), 'utf8')) as { hud: { preset: string } }).hud.preset).toBe('minimal');
    expect(statusline().stdout.trim().split('\n')).toHaveLength(1);
    expect(k(['init']).status).toBe(0);
    expect(k(['hud', 'preset', 'full']).status).toBe(0);
    expect(k(['config', 'get', 'hud.preset']).stdout).toMatch(/full/);
    expect(k(['hud', 'preset', 'huge']).status).not.toBe(0);
    expect(k(['hud', 'verbosity', 'verbose', '--scope', 'user']).status).toBe(0);
    expect(k(['hud', 'verbosity', 'chatty']).status).not.toBe(0);
    expect(k(['hud', 'diagnostics']).stdout).toMatch(/terminal config: verbosity verbose/);
  });

  it('the session-start banner follows terminal.verbosity', () => {
    expect(k(['init']).status).toBe(0);
    const banner = () => (JSON.parse(k(['hook', 'session-start'], JSON.stringify({ session_id: 's1', cwd: root, source: 'startup' })).stdout || '{}') as { systemMessage?: string }).systemMessage;
    expect(banner()).toMatch(/^Kilamu Code v\d+\.\d+\.\d+ · telemetry on · no active execution · kilamu hud show$/);
    expect(k(['hud', 'verbosity', 'verbose']).status).toBe(0);
    expect(banner()).toMatch(/statusline not installed: kilamu hud setup/);
    expect(k(['hud', 'verbosity', 'quiet']).status).toBe(0);
    expect(banner()).toBeUndefined();
  });

  it('reset needs --yes and clears counters and the snapshot', () => {
    expect(k(['init']).status).toBe(0);
    gate({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'a' });
    statusline();
    expect(k(['hud', 'reset', '--session', 's1']).stdout).toMatch(/--yes/);
    expect(k(['hud', 'reset', '--session', 's1', '--yes']).status).toBe(0);
    expect(k(['hud', 'show', '--session', 's1']).stdout).toContain('no statusline data captured yet');
  });

  it('setup maps to statusline install (dry run changes nothing)', () => {
    expect(k(['init']).status).toBe(0);
    const r = k(['hud', 'setup', '--dry-run']);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Would set/);
    expect(existsSync(join(root, '.claude', 'settings.local.json'))).toBe(false);
  });

  it('kilamu report adds the session activity measured by telemetry', () => {
    expect(k(['init']).status).toBe(0);
    writeFileSync(join(root, '.kilamu/cache/p.json'), JSON.stringify({ objective: 'Report', tasks: [{ id: 'R1', title: 'r', files: ['r.js'], acceptance: [{ kind: 'file_exists', path: 'r.js' }] }] }));
    expect(k(['plan', 'create', '--file', '.kilamu/cache/p.json']).status).toBe(0);
    expect(k(['hook', 'session-start'], JSON.stringify({ session_id: 's1', cwd: root, source: 'startup' })).status).toBe(0);
    gate({ hook_event_name: 'PostToolUse', tool_name: 'mcp__db__query', tool_use_id: 'm1' });
    const r = k(['report']);
    expect(r.stdout).toContain('Session activity (MEASURED from hooks, session s1):');
    expect(r.stdout).toMatch(/tools 1 \(0 failed\) · skills 0 · MCP servers 1 \(1 calls\)/);
  });

  it('log stays within its session and fills --limit with visible entries in a busy session', () => {
    expect(k(['init']).status).toBe(0);
    const planFor = (id: string) => {
      writeFileSync(join(root, `.kilamu/cache/${id}.json`), JSON.stringify({ objective: `obj ${id}`, tasks: [{ id, title: id, files: [`${id}.js`], acceptance: [{ kind: 'file_exists', path: `${id}.js` }] }] }));
    };
    gate({ hook_event_name: 'SubagentStart', agent_id: 'g0', agent_type: 'Early' });
    // another session's execution: its PLANNER line must not appear in s1's log
    planFor('X1');
    const other = runScript(BIN, ['plan', 'create', '--file', '.kilamu/cache/X1.json'], { cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...env(), KILAMU_SESSION_ID: 's2' } });
    expect(other.status).toBe(0);
    planFor('M1');
    const mine = runScript(BIN, ['plan', 'create', '--file', '.kilamu/cache/M1.json'], { cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...env(), KILAMU_SESSION_ID: 's1' } });
    for (let i = 0; i < 12; i++) gate({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: `b${i}` }); // routine noise
    const log = k(['hud', 'log', '--session', 's1', '--limit', '3']).stdout;
    expect(log).toMatch(/\[AGENT\] Early started/); // older than the 12 routine events, still within the limit
    expect(log).not.toMatch(/obj X1/);
    expect(mine.status).toBe(0);
    expect(log).toMatch(/\[PLANNER\] execution planned/);
    // --only and quiet apply before --limit; JSON follows the verbosity
    expect(k(['hud', 'log', '--session', 's1', '--only', 'AGENT', '--limit', '1']).stdout).toMatch(/\[AGENT\] Early started/);
    expect(k(['hud', 'log', '--session', 's1', '--verbosity', 'quiet', '--limit', '1']).stdout).toMatch(/\[PLANNER\]/);
    const json = JSON.parse(k(['hud', 'log', '--session', 's1', '--json']).stdout) as { entries: Array<{ level: string }> };
    expect(json.entries.every((e) => e.level === 'quiet' || e.level === 'normal')).toBe(true);
  });

  it('user-scope settings refuse prototype keys and symlinked files, and are private', () => {
    expect(k(['hud', 'preset', 'focused', '--scope', 'user']).status).toBe(0);
    if (process.platform !== 'win32') expect(statSync(userConfigFile()).mode & 0o777).toBe(0o600);
    expect(k(['hud', 'verbosity', 'verbose', '--scope', 'user']).status).toBe(0);
    expect(k(['config', 'set', '__proto__.x', '1']).status).not.toBe(0);
    rmSync(userConfigFile());
    mkdirSync(join(root, 'elsewhere'));
    if (process.platform !== 'win32') {
      symlinkSync(join(root, 'elsewhere', 'target.json'), userConfigFile());
      expect(k(['hud', 'preset', 'full', '--scope', 'user']).status).not.toBe(0);
      expect(existsSync(join(root, 'elsewhere', 'target.json'))).toBe(false);
      rmSync(userConfigFile());
    }
  });

  it('SessionStart keeps the model context when the banner cannot be built', () => {
    expect(k(['init']).status).toBe(0);
    expect(k(['config', 'set', 'hints.sessionStart', 'true']).status).toBe(0); // off by default
    mkdirSync(join(userConfigFile(), '..'), { recursive: true });
    writeFileSync(userConfigFile(), '{ broken');
    const r = k(['hook', 'session-start'], JSON.stringify({ session_id: 's1', cwd: root, source: 'startup' }));
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as { hookSpecificOutput?: { additionalContext?: string }; systemMessage?: string };
    expect(out.hookSpecificOutput?.additionalContext).toMatch(/kilamu-code:orchestrate/);
    expect(out.systemMessage).toBeUndefined();
  });

  // Skipped on Windows: the test stops the loop with a signal, which reaches the `sh` launcher there but not
  // its Node child (no POSIX signals), leaving the process running. The loop itself is plain Node.
  it.skipIf(process.platform === 'win32')('watch and log --follow keep printing until interrupted', () => {
    expect(k(['init']).status).toBe(0);
    gate({ hook_event_name: 'SubagentStart', agent_id: 'g1', agent_type: 'Explore' });
    const watched = runFor(['hud', 'watch', '--session', 's1', '--interval', '1'], 8_000);
    expect((watched.match(/KILAMU CODE/g) ?? []).length).toBeGreaterThanOrEqual(1);
    const followed = runFor(['hud', 'log', '--session', 's1', '--follow'], 6_000);
    expect(followed).toMatch(/\[AGENT\] Explore started/);
  });
});
