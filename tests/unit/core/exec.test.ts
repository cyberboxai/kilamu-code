import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, windowsArgv } from '../../../src/core/exec.ts';

describe('windowsArgv (npm/npx without a shell on Windows)', () => {
  const execPath = join('C:', 'Program Files', 'nodejs', 'node.exe');
  const cli = (tool: string) => join('C:', 'Program Files', 'nodejs', 'node_modules', 'npm', 'bin', `${tool}-cli.js`);
  const win = { platform: 'win32' as const, execPath, exists: () => true };

  it('runs npm and npx through node with npm\'s CLI script', () => {
    expect(windowsArgv(['npm', 'test'], win)).toEqual([execPath, cli('npm'), 'test']);
    expect(windowsArgv(['NPX.cmd', 'vitest', 'run'], win)).toEqual([execPath, cli('npx'), 'vitest', 'run']);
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
