import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveWindowsProgram, run, windowsArgv } from '../../../src/core/exec.ts';

describe('windowsArgv (npm/npx without a shell on Windows)', () => {
  const execPath = join('C:', 'Program Files', 'nodejs', 'node.exe');
  const cli = (tool: string) => join('C:', 'Program Files', 'nodejs', 'node_modules', 'npm', 'bin', `${tool}-cli.js`);
  const win = { platform: 'win32' as const, execPath, exists: () => true };

  it('runs npm and npx through node with npm\'s CLI script', () => {
    expect(windowsArgv(['npm', 'test'], win)).toEqual([execPath, cli('npm'), 'test']);
    expect(windowsArgv(['npx', 'vitest', 'run'], win)).toEqual([execPath, cli('npx'), 'vitest', 'run']);
  });

  it('rewrites only the exact names the verification policy allows', () => {
    for (const name of ['NPM', 'npm.cmd', 'NPX.cmd', 'npm.exe', './npm']) expect(windowsArgv([name, 'test'], win)).toEqual([name, 'test']);
  });

  it('leaves other programs, other platforms and missing npm installs unchanged', () => {
    expect(windowsArgv(['node', 'x.js'], win)).toEqual(['node', 'x.js']);
    expect(windowsArgv(['pnpm', 'test'], win)).toEqual(['pnpm', 'test']);
    expect(windowsArgv(['npmx', 'test'], win)).toEqual(['npmx', 'test']);
    expect(windowsArgv(['npm', 'test'], { ...win, platform: 'linux' })).toEqual(['npm', 'test']);
    expect(windowsArgv(['npm', 'test'], { ...win, exists: () => false })).toEqual(['npm', 'test']);
  });

  it('runs npm for real on this platform', async () => {
    const r = await run(['npm', '--version'], { cwd: process.cwd(), timeoutMs: 60_000 });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(r.argv).toEqual(['npm', '--version']);
  });
});

describe('resolveWindowsProgram (PATH only, never the working directory)', () => {
  const files = new Set([win32.join('C:\\Tools', 'go.exe'), win32.join('C:\\Bin', 'tsc.com'), win32.join('C:\\Bin', 'go.exe')]);
  const exists = (p: string) => files.has(p);

  it('takes the first PATH directory holding an .exe or .com, skipping relative and empty entries', () => {
    expect(resolveWindowsProgram('go', '.;;relative\\dir;C:\\Tools;C:\\Bin', exists)).toBe(win32.join('C:\\Tools', 'go.exe'));
    expect(resolveWindowsProgram('tsc', '"C:\\Bin"', exists)).toBe(win32.join('C:\\Bin', 'tsc.com'));
    expect(resolveWindowsProgram('go.exe', 'C:\\Bin', exists)).toBe(win32.join('C:\\Bin', 'go.exe'));
    expect(resolveWindowsProgram('go', '.', exists)).toBeNull();
    expect(resolveWindowsProgram('go', undefined, exists)).toBeNull();
  });

  it.runIf(process.platform === 'win32')('does not run a program planted in the working directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kilamu-plant-'));
    try {
      copyFileSync(process.execPath, join(dir, 'kilamu-planted.exe'));
      const r = await run(['kilamu-planted', '--version'], { cwd: dir, timeoutMs: 30_000 });
      expect(r.exitCode).not.toBe(0);
      expect(r.stderr).toMatch(/ENOENT/);
      expect((await run(['node', '--version'], { cwd: dir, timeoutMs: 30_000 })).exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
