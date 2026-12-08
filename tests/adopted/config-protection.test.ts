import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADOPTED_CHECKS } from '../../src/adopted/checks.ts';
import { checkConfigProtection, isProtectedName, targetPaths } from '../../src/adopted/config-protection.ts';

describe('A2 linter and formatter config protection (adapted from ECC config-protection.js)', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'kilamu-cfgprot-'));
    mkdirSync(join(root, 'packages', 'web'), { recursive: true });
    for (const f of ['.eslintrc.json', 'eslint.config.base.mjs', '.prettierignore', 'biome.json', 'vitest.config.ts', 'tsconfig.json', 'pyproject.toml']) writeFileSync(join(root, f), '{}');
    writeFileSync(join(root, 'packages', 'web', 'eslint.config.js'), 'export default []');
    symlinkSync(join(root, 'missing-target'), join(root, '.stylelintrc'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const check = (tool: string, input: Record<string, unknown>) => checkConfigProtection(tool, input, root);

  it('asks before an existing lint config, shared config or ignore file is modified', () => {
    expect(check('Edit', { file_path: '.eslintrc.json', old_string: '"error"', new_string: '"off"' })?.rule).toBe('config-protection');
    expect(check('Write', { file_path: join(root, 'eslint.config.base.mjs'), content: '' })?.decision).toBe('ask');
    expect(check('Edit', { file_path: '.prettierignore', old_string: '', new_string: 'src/' })).not.toBeNull();
    expect(check('Write', { file_path: 'packages/web/eslint.config.js', content: '' })).not.toBeNull();
    expect(check('Write', { file_path: 'biome.json', content: '{}' })).not.toBeNull();
  });

  it('treats a dangling symlink at a protected path as an existing config', () => {
    expect(check('Write', { file_path: '.stylelintrc', content: '{}' })).not.toBeNull();
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('fails closed: a stat error other than ENOENT counts as an existing config', () => {
    const locked = join(root, 'locked');
    mkdirSync(locked);
    writeFileSync(join(locked, '.eslintrc.json'), '{}');
    chmodSync(locked, 0o000);
    try {
      expect(check('Write', { file_path: 'locked/.eslintrc.json', content: '{}' })).not.toBeNull();
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it('matches case variants and every MultiEdit entry path', () => {
    expect(isProtectedName('.ESLINTRC.JSON')).toBe(true);
    expect(isProtectedName('.ESLINTIGNORE')).toBe(true); // only the lowercase Set lookup covers this one
    expect(targetPaths({ file_path: 'src/a.ts', edits: [{ file_path: '.eslintrc.json' }, null, { old_string: 'x' }] })).toEqual(['src/a.ts', '.eslintrc.json']);
    expect(check('MultiEdit', { file_path: 'src/a.ts', edits: [{ file_path: '.eslintrc.json', old_string: 'a', new_string: 'b' }] })).not.toBeNull();
  });

  it('allows creating a config that does not exist yet, build and test configs, and other tools', () => {
    expect(check('Write', { file_path: '.prettierrc.json', content: '{}' })).toBeNull();
    expect(check('Edit', { file_path: 'vitest.config.ts', old_string: 'a', new_string: 'b' })).toBeNull();
    expect(check('Edit', { file_path: 'tsconfig.json', old_string: 'a', new_string: 'b' })).toBeNull();
    expect(check('Edit', { file_path: 'pyproject.toml', old_string: 'a', new_string: 'b' })).toBeNull();
    expect(check('Edit', { file_path: 'src/eslint-helpers.ts', old_string: 'a', new_string: 'b' })).toBeNull();
    expect(check('Read', { file_path: '.eslintrc.json' })).toBeNull();
    expect(check('Bash', { command: 'cat .eslintrc.json' })).toBeNull();
  });

  it('is registered as an adopted check', () => {
    expect(ADOPTED_CHECKS.map((c) => c.id)).toContain('config-protection');
  });
});

describe.skipIf(process.platform === 'win32')('A2 through the real hook process', () => {
  let project: string;
  const ROOT = join(import.meta.dirname, '..', '..');
  const env = () => ({ ...process.env, CLAUDE_PROJECT_DIR: project, KILAMU_PROJECT_DIR: project, KILAMU_DATA_DIR: '' });
  const hook = (input: Record<string, unknown>, extra: Record<string, string> = {}) => {
    const r = spawnSync('sh', [join(ROOT, 'hooks/adopted-pretool.sh')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: input }), encoding: 'utf8', env: { ...env(), ...extra } });
    expect(r.status).toBe(0);
    return r.stdout.trim() ? (JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision : 'none';
  };
  const kilamu = (...args: string[]) => expect(spawnSync(join(ROOT, 'bin', 'kilamu'), args, { cwd: project, encoding: 'utf8', env: env() }).status).toBe(0);
  beforeAll(() => {
    project = mkdtempSync(join(tmpdir(), 'kilamu-cfgprot-hook-'));
    writeFileSync(join(project, '.eslintrc.json'), '{}');
    kilamu('init');
  });
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  it('is silent until enabled, asks under standard, denies under strict, and can be disabled by id', () => {
    const edit = { file_path: join(project, '.eslintrc.json'), old_string: '{}', new_string: '{"rules":{}}' };
    expect(hook(edit)).toBe('none');
    kilamu('config', 'set', 'adopted.enabled', 'true');
    expect(hook(edit)).toBe('ask');
    expect(hook(edit, { KILAMU_HOOK_PROFILE: 'strict' })).toBe('deny');
    expect(hook(edit, { KILAMU_HOOK_PROFILE: 'minimal' })).toBe('none');
    expect(hook(edit, { KILAMU_DISABLED_HOOKS: 'config-protection' })).toBe('none');
    expect(hook({ file_path: join(project, 'src', 'a.ts'), old_string: 'a', new_string: 'b' })).toBe('none');
  });
});
