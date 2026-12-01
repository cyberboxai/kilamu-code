import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveHudConfig, userConfigFile } from '../../src/core/config.ts';
import { projectPaths } from '../../src/core/paths.ts';
import { visibleWidth } from '../../src/observability/hud/theme.ts';
import { spawnSync } from 'node:child_process';
import { runScript } from '../helpers/launcher.ts';

const REPO = resolve(import.meta.dirname, '..', '..');
const BIN = join(REPO, 'bin', 'kilamu');
const GATE = join(REPO, 'hooks', 'telemetry.sh');
let root: string;

const env = (extra: Record<string, string> = {}) => ({ ...process.env, KILAMU_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, CLAUDE_ENV_FILE: '', KILAMU_SESSION_ID: '', NO_COLOR: '1', COLUMNS: '', LANG: 'en_US.UTF-8', TERM: 'xterm-256color', TMUX: '', WT_SESSION: '1', ...extra }); // a Unicode-capable terminal on every OS (glyph auto-detection is unit-tested)
const k = (args: string[], stdin?: string, extra: Record<string, string> = {}) => runScript(BIN, args, { cwd: root, input: stdin, encoding: 'utf8', timeout: 60_000, env: env(extra) });
const payload = (over: Record<string, unknown> = {}) => JSON.stringify({
  session_id: 's1', version: '2.1.332', model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'high' },
  workspace: { project_dir: root, current_dir: root },
  context_window: { used_percentage: 25, context_window_size: 200_000, current_usage: { input_tokens: 40_000, cache_read_input_tokens: 8_000, cache_creation_input_tokens: 2_000, output_tokens: 900 }, total_input_tokens: 1_000, total_output_tokens: 10 },
  cost: { total_cost_usd: 0.42, total_duration_ms: 2_964_000 },
  ...over,
});
const render = (over: Record<string, unknown> = {}, extra: Record<string, string> = {}) => {
  const r = k(['statusline'], payload(over), extra);
  expect(r.status).toBe(0);
  return r.stdout.replace(/\n$/, '');
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-hud-e2e-'));
  rmSync(userConfigFile(), { force: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('Kilamu HUD statusline (end to end)', { timeout: 180_000 }, () => {
  it('renders platform data in an uninitialised project: three lines, ? for counters, no ANSI under NO_COLOR, no state created', () => {
    const out = render();
    const lines = out.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^\[KILAMU v\d+\.\d+\.\d+\] branch:n\/a$/); // no Claude Code version; not a git repository
    expect(lines[1]).toBe('Model: Opus 5.5 | effort:high | thinking:? | 5h:n/a | 7d:n/a | session:49m | ctx:[███░░░░░░░]25% 50K/200K | ~$0.42 | cache:16%');
    expect(lines[2]).toBe('🔧? | fail:? | SKL:? | MCP:? | 🤖? | SUB:? | HOOK:?/?');
    expect(out).not.toMatch(/\u001b\[|2\.1\.332/);
    expect(existsSync(join(root, '.kilamu'))).toBe(false);
  });

  it('shows the installed Kilamu version from the plugin manifest', () => {
    const v = (JSON.parse(readFileSync(join(REPO, '.claude-plugin', 'plugin.json'), 'utf8')) as { version: string }).version;
    expect(render()).toContain(`[KILAMU v${v}]`);
  });

  it('shows real session telemetry in an initialised project', () => {
    expect(k(['init']).status).toBe(0);
    for (const id of ['t1', 't2']) {
      runScript(GATE, [], { cwd: root, input: JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: id }), encoding: 'utf8', timeout: 60_000, env: env() });
    }
    expect(k(['config', 'set', 'hud.glyphs', 'ascii']).status).toBe(0);
    const out = render();
    expect(out.split('\n')[2]).toMatch(/^tools:2 \| fail:0 \| SKL:0 \| MCP:0 \| active:0 \| SUB:0 \| HOOK:1\/\d+$/);
    // another session's statusline does not see s1's counters
    expect(render({ session_id: 's2' })).toMatch(/tools:0 \|/);
  });

  it('records usage samples in telemetry.db and leaves `kilamu usage` working', () => {
    expect(k(['init']).status).toBe(0);
    render();
    expect(existsSync(projectPaths(root).telemetryDbFile)).toBe(true);
    expect(k(['usage']).stdout).toMatch(/MEASURED/);
  });

  it('applies user-scope then project HUD settings, and falls back to defaults on an invalid file', () => {
    mkdirSync(join(userConfigFile(), '..'), { recursive: true });
    writeFileSync(userConfigFile(), JSON.stringify({ hud: { preset: 'minimal', glyphs: 'ascii' } }));
    expect(render().split('\n')).toHaveLength(1); // the user-scope minimal preset applies
    expect(k(['init']).status).toBe(0);
    expect(k(['config', 'set', 'hud.preset', 'full']).status).toBe(0);
    expect(render()).toContain('tools 0 (0 ok, 0 failed)'); // full preset detail line
    expect(render()).toContain('tools:0 | fail:0'); // the user-scope ascii glyphs still apply
    expect(resolveHudConfig(projectPaths(root)).preset).toBe('full');
    writeFileSync(userConfigFile(), '{ broken');
    expect(render()).toContain('[KILAMU v'); // still renders, with defaults
  });

  it('drops fields to fit COLUMNS minus Claude Code\'s margin, keeping three lines', () => {
    const out = render({}, { COLUMNS: '50' });
    expect(out.split('\n')).toHaveLength(3);
    for (const row of out.split('\n')) expect(visibleWidth(row)).toBeLessThanOrEqual(46);
  });

  it('degrades to the identity on unusable input', () => {
    const r = k(['statusline'], 'not json');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^\[KILAMU/);
  });

  it('installs with refreshInterval from hud.refreshIntervalSec (0 leaves it out)', () => {
    expect(k(['init']).status).toBe(0);
    expect(k(['statusline', 'install', '--scope', 'project']).status).toBe(0);
    const read = () => (JSON.parse(readFileSync(join(root, '.claude', 'settings.local.json'), 'utf8')) as { statusLine: Record<string, unknown> }).statusLine;
    expect(read().refreshInterval).toBe(15);
    expect(k(['config', 'set', 'hud.refreshIntervalSec', '0']).status).toBe(0);
    expect(k(['statusline', 'install', '--scope', 'project', '--force']).status).toBe(0);
    expect(read().refreshInterval).toBeUndefined();
  });
  it('keeps the execution line when telemetry.db is unusable; counters show ?', () => {
    expect(k(['init']).status).toBe(0);
    const plan = { objective: 'Ship the HUD', tasks: [{ id: 'H1', title: 'hud', files: ['src/h.js'], acceptance: [{ kind: 'file_exists', path: 'src/h.js' }] }] };
    writeFileSync(join(root, '.kilamu/cache/p.json'), JSON.stringify(plan));
    expect(k(['plan', 'create', '--file', '.kilamu/cache/p.json']).status).toBe(0);
    rmSync(projectPaths(root).telemetryDbFile, { force: true });
    for (const ext of ['-wal', '-shm']) rmSync(projectPaths(root).telemetryDbFile + ext, { force: true });
    mkdirSync(projectPaths(root).telemetryDbFile); // every open fails
    const out = render();
    expect(out).toContain('exec:Ship the HUD | TASK:0/1');
    expect(out).toContain('Model: Opus 5.5');
    expect(out).toContain('🔧? | fail:?');
  });

  it('ignores HUD settings in a .kilamu/ that kilamu init did not create', () => {
    mkdirSync(join(root, '.kilamu'), { recursive: true });
    writeFileSync(join(root, '.kilamu', 'config.json'), JSON.stringify({ hud: { glyphs: 'ascii' } }));
    expect(render()).toContain('🔧?'); // default glyphs, not the planted ascii
  });

  it('runs git status only in initialised projects; elsewhere reads the branch from .git/HEAD', () => {
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    if (git('init', '-q', '-b', 'hud-branch').status !== 0) return; // no git on this machine
    writeFileSync(join(root, 'a.txt'), '1\n');
    git('add', 'a.txt');
    expect(git('commit', '-q', '-m', 'init').status).toBe(0);
    writeFileSync(join(root, 'a.txt'), '2\n'); // a tracked change: only `git status` can see it
    expect(render().split('\n')[0]).toMatch(/ branch:hud-branch$/); // no symbols: git did not run
    expect(k(['init']).status).toBe(0);
    expect(render().split('\n')[0]).toMatch(/ branch:hud-branch !1 \?1$/); // a.txt modified; .kilamu/ (its .gitignore keeps itself) untracked
  });
});

describe('HUD config validation', { timeout: 120_000 }, () => {
  it('rejects invalid presets, glyph modes and intervals, and unknown user-scope sections', () => {
    expect(k(['init']).status).toBe(0);
    expect(k(['config', 'set', 'hud.preset', 'huge']).status).not.toBe(0);
    expect(k(['config', 'set', 'hud.glyphs', 'fancy']).status).not.toBe(0);
    expect(k(['config', 'set', 'hud.refreshIntervalSec', '1.5']).status).not.toBe(0);
    expect(k(['config', 'set', 'hud.show.toolCalls', 'false']).status).toBe(0);
    mkdirSync(join(userConfigFile(), '..'), { recursive: true });
    writeFileSync(userConfigFile(), JSON.stringify({ execution: { mode: 'TEAM' } }));
    expect(() => resolveHudConfig(null)).toThrow(/only hud/);
  });
});
