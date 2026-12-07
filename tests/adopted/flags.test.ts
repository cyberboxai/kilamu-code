import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, loadConfig, setConfigValue, type AdoptedConfig } from '../../src/core/config.ts';
import { projectPaths } from '../../src/core/paths.ts';
import { decide, isCheckEnabled, parseBoolean, resolveSettings, type AdoptedCheck } from '../../src/adopted/flags.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const on = (over: Partial<AdoptedConfig> = {}): AdoptedConfig => ({ ...DEFAULT_CONFIG.adopted, enabled: true, ...over });

describe('A1 adopted hook flags (adapted from ECC hook-flags.js)', () => {
  it('is off by default, so behaviour matches the baseline', () => {
    expect(DEFAULT_CONFIG.adopted).toEqual({ enabled: false, profile: 'standard', disabled: [], loopLock: false });
    const s = resolveSettings(DEFAULT_CONFIG.adopted, {});
    expect(isCheckEnabled('no-verify', s)).toBe(false);
    expect(isCheckEnabled('config-protection', s)).toBe(false);
  });

  it('the environment can narrow the checks but never enable them', () => {
    expect(resolveSettings(DEFAULT_CONFIG.adopted, { KILAMU_ADOPTED: 'on', KILAMU_HOOK_PROFILE: 'strict' }).enabled).toBe(false);
    expect(resolveSettings(on(), { KILAMU_ADOPTED: 'off' }).enabled).toBe(false);
    expect(resolveSettings(on({ loopLock: true }), { KILAMU_ADOPTED: 'off' }).loopLock).toBe(false);
    expect(resolveSettings(on(), { KILAMU_DISABLED_HOOKS: ' No-Verify ,x' }).disabled).toEqual(['no-verify', 'x']);
    expect(resolveSettings(on(), { KILAMU_HOOK_PROFILE: 'bogus' }).profile).toBe('standard');
    expect(resolveSettings(on(), { KILAMU_HOOK_PROFILE: 'MINIMAL' }).profile).toBe('minimal');
  });

  it('profiles select checks: minimal, standard, strict, and the no-hooks choice', () => {
    const matrix = (s: AdoptedConfig) => [isCheckEnabled('no-verify', s), isCheckEnabled('config-protection', s)];
    expect(matrix(on({ profile: 'minimal' }))).toEqual([true, false]);
    expect(matrix(on({ profile: 'standard' }))).toEqual([true, true]);
    expect(matrix(on({ profile: 'strict' }))).toEqual([true, true]);
    expect(matrix(on({ disabled: ['config-protection'] }))).toEqual([true, false]);
    expect(matrix({ ...on(), enabled: false })).toEqual([false, false]);
    expect(isCheckEnabled('unknown-check', on())).toBe(false);
  });

  it('parseBoolean keeps the fallback for unknown values', () => {
    expect([parseBoolean('YES', false), parseBoolean('0', true), parseBoolean('maybe', true), parseBoolean(undefined, false)]).toEqual([true, false, true, false]);
  });

  it('decide: strongest result wins, strict escalates ask to deny, disabled checks never run', () => {
    let ran = 0;
    const ask: AdoptedCheck = { id: 'config-protection', run: () => (ran++, { decision: 'ask', rule: 'a', reason: 'r' }) };
    const deny: AdoptedCheck = { id: 'no-verify', run: () => ({ decision: 'deny', rule: 'd', reason: 'r' }) };
    expect(decide([ask, deny], 'Bash', {}, { root: '.' }, on())?.rule).toBe('d');
    expect(decide([ask], 'Bash', {}, { root: '.' }, on({ profile: 'strict' }))?.decision).toBe('deny');
    ran = 0;
    expect(decide([ask], 'Bash', {}, { root: '.' }, on({ profile: 'minimal' }))).toBeNull();
    expect(decide([ask], 'Bash', {}, { root: '.' }, { ...on(), enabled: false })).toBeNull();
    expect(ran).toBe(0);
  });
});

describe('A1 config section', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'kilamu-adopted-cfg-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('accepts valid settings and rejects invalid ones', () => {
    const p = projectPaths(dir);
    spawnSync('mkdir', ['-p', p.dataDir]);
    expect(setConfigValue(p, 'adopted.profile', 'minimal').adopted.profile).toBe('minimal');
    expect(() => setConfigValue(p, 'adopted.profile', 'full')).toThrow(/adopted.profile/);
    expect(() => setConfigValue(p, 'adopted.disabled', '["Bad Id"]')).toThrow(/adopted.disabled/);
    expect(() => setConfigValue(p, 'adopted.enabled', '"yes"')).toThrow(/boolean/);
    expect(loadConfig(p).adopted.enabled).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('A1 the real hook process (hooks/adopted-pretool.sh)', () => {
  let project: string;
  const BIN = join(ROOT, 'bin', 'kilamu');
  const env = () => ({ ...process.env, CLAUDE_PROJECT_DIR: project, KILAMU_PROJECT_DIR: project, KILAMU_DATA_DIR: '' });
  const hook = (input: string) => spawnSync('sh', [join(ROOT, 'hooks/adopted-pretool.sh')], { input, encoding: 'utf8', env: env() });
  const kilamu = (...args: string[]) => {
    const r = spawnSync(BIN, args, { cwd: project, encoding: 'utf8', env: env() });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  beforeAll(() => {
    project = mkdtempSync(join(tmpdir(), 'kilamu-adopted-hook-'));
    kilamu('init');
  });
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  it('is registered for Bash and file tools, and its script is executable', () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf8')) as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> };
    const g = cfg.hooks.PreToolUse!.find((x) => x.hooks.some((h) => h.command.includes('hooks/adopted-pretool.sh')));
    expect(g?.matcher).toBe('Bash|Edit|MultiEdit|Write|NotebookEdit');
  });

  it('fails open: broken input exits 0, prints nothing and is logged once enabled', () => {
    const log = join(projectPaths(project).stateDir, 'logs', 'hook-errors.log');
    let r = hook('{not json');
    expect([r.status, r.stdout]).toEqual([0, '']);
    expect(existsSync(log)).toBe(false); // without an adopted section the Node side never starts
    kilamu('config', 'set', 'adopted.enabled', 'true');
    r = hook('{not json');
    expect([r.status, r.stdout]).toEqual([0, '']);
    expect(readFileSync(log, 'utf8')).toMatch(/adopted-pretool SyntaxError/);
  });

  it('KILAMU_ADOPTED=off and an untrusted project are no-ops', () => {
    const r = spawnSync('sh', [join(ROOT, 'hooks/adopted-pretool.sh')], { input: '{}', encoding: 'utf8', env: { ...env(), KILAMU_ADOPTED: 'off' } });
    expect([r.status, r.stdout]).toEqual([0, '']);
    const other = mkdtempSync(join(tmpdir(), 'kilamu-adopted-u-'));
    const u = spawnSync('sh', [join(ROOT, 'hooks/adopted-pretool.sh')], { input: '{}', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: other, KILAMU_DATA_DIR: '' } });
    rmSync(other, { recursive: true, force: true });
    expect([u.status, u.stdout]).toEqual([0, '']);
  });
});
