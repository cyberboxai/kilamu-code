import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildGuard, checkGuard, OUT_DIR, writeGuard } from '../../../scripts/build-guard.ts';
import { evaluate } from '../../../src/safety/guard.ts';

/**
 * hooks/guard.sh runs a type-stripped copy of the guard (hooks/guard-js) for start-up speed. These tests keep
 * that copy identical to what src/ gives, and check that the copy decides exactly like the TypeScript.
 */
const ROOT = resolve(import.meta.dirname, '../../..');
const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

describe('the generated guard copy', () => {
  it('is up to date with src/ (run: node scripts/build-guard.ts)', () => {
    expect(checkGuard()).toEqual([]);
  });

  it('covers the whole import closure of the guard entry and imports only .mjs siblings and node: builtins', () => {
    const files = buildGuard();
    expect([...files.keys()]).toContain('safety/guard-main.ts');
    expect([...files.keys()]).toContain('safety/guard.ts');
    for (const [rel, js] of files) {
      for (const m of js.matchAll(/\bfrom\s+'([^']+)'/g)) expect(m[1], rel).toMatch(/^node:|^\.{1,2}\/.*\.mjs$/);
      expect(js, rel).not.toMatch(/\.ts'/);
    }
  });

  it('the check reports a stale, missing or extra file, so a forgotten rebuild fails the suite', () => {
    const root = tempDir('kilamu-guard-build-');
    cpSync(join(ROOT, 'src'), join(root, 'src'), { recursive: true });
    writeGuard(root);
    expect(checkGuard(root)).toEqual([]);
    // A rule changed in src/ without a rebuild.
    const guardSrc = join(root, 'src/safety/guard.ts');
    writeFileSync(guardSrc, `${readFileSync(guardSrc, 'utf8')}\nexport const changed = 1;\n`);
    expect(checkGuard(root)).toEqual([`stale ${OUT_DIR}/safety/guard.mjs`]);
    writeGuard(root);
    rmSync(join(root, OUT_DIR, 'core/errors.mjs'));
    writeFileSync(join(root, OUT_DIR, 'leftover.mjs'), '');
    expect(checkGuard(root).sort()).toEqual([`extra ${OUT_DIR}/leftover.mjs`, `missing ${OUT_DIR}/core/errors.mjs`]);
  });

  it('treats a CRLF checkout (Windows, core.autocrlf) of src/ and of the copy as up to date', () => {
    const root = tempDir('kilamu-guard-crlf-');
    cpSync(join(ROOT, 'src'), join(root, 'src'), { recursive: true });
    writeGuard(root);
    const crlf = (p: string) => writeFileSync(p, readFileSync(p, 'utf8').replace(/\r?\n/g, '\r\n'));
    crlf(join(root, 'src/safety/guard.ts'));
    crlf(join(root, OUT_DIR, 'safety/guard.mjs'));
    expect(checkGuard(root)).toEqual([]);
    expect([...buildGuard(root).keys()].every((k) => !k.includes('\\'))).toBe(true);
  });

  it('decides exactly like the TypeScript guard', async () => {
    const js = (await import(join(ROOT, OUT_DIR, 'safety/guard.mjs'))) as { evaluate: typeof evaluate };
    const calls: Array<[string, Record<string, unknown>, string | null]> = [
      ['Bash', { command: 'rm -rf /' }, null],
      ['Bash', { command: 'git push --force origin main' }, null],
      ['Bash', { command: "sh -c 'git clean -ffd'" }, null],
      ['Bash', { command: 'cat .env' }, null],
      ['Bash', { command: 'crontab jobs.txt' }, null],
      ['Bash', { command: 'npm test' }, null],
      ['Read', { file_path: 'id_rsa' }, 'id_rsa'],
      ['Write', { content: 'x' }, '/etc/hosts'],
      ['Edit', { old_string: 'expect(a).toBe(1);', new_string: 'expect(a).toBeDefined();' }, 'tests/a.test.ts'],
      ['Edit', { old_string: 'a', new_string: 'b' }, 'src/a.ts'],
    ];
    for (const [tool, input, path] of calls) expect(js.evaluate(tool, input, path), `${tool} ${JSON.stringify(input)}`).toEqual(evaluate(tool, input, path));
  });
});

describe.skipIf(process.platform === 'win32')('hooks/guard.sh without the generated copy', () => {
  it('falls back to the TypeScript entry, so the guard never silently turns off', () => {
    const plugin = tempDir('kilamu-guard-fallback-');
    mkdirSync(join(plugin, 'hooks'));
    cpSync(join(ROOT, 'hooks/guard.sh'), join(plugin, 'hooks/guard.sh'));
    symlinkSync(join(ROOT, 'src'), join(plugin, 'src'));
    const project = tempDir('kilamu-guard-fallback-p-');
    const r = spawnSync('sh', [join(plugin, 'hooks/guard.sh')], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'fb', cwd: project, tool_name: 'Bash', tool_input: { command: 'rm -rf ~' } }),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: project, KILAMU_DATA_DIR: '' },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/"permissionDecision":"deny"/);
  });
});
