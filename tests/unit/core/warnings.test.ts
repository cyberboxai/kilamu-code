import { describe, expect, it } from 'vitest';
// @ts-expect-error plain-JS module without declarations (it must run before TypeScript is available)
import { warningListener } from '../../../src/warnings.mjs';

type Listener = ((w: Error & { code?: string }) => void) | null;
const make = (env: Record<string, string> = {}, execArgv: string[] = []) => {
  const out: string[] = [];
  const listener = warningListener({ env, execArgv, pid: 42, write: (s: string) => out.push(s) }) as Listener;
  return { out, listener };
};
const warning = (name: string, message: string, code?: string) => Object.assign(new Error(message), { name, ...(code ? { code } : {}) });

describe('warning filter (ADR-018)', () => {
  it('hides only ExperimentalWarning and prints others in Node\'s format with a one-time hint', () => {
    const { out, listener } = make();
    listener!(warning('ExperimentalWarning', 'SQLite is an experimental feature'));
    listener!(warning('DeprecationWarning', 'old api', 'DEP0005'));
    listener!(warning('MyWarning', 'x'));
    expect(out).toEqual([
      '(node:42) [DEP0005] DeprecationWarning: old api\n',
      '(Use `node --trace-warnings ...` to show where the warning was created)\n',
      '(node:42) MyWarning: x\n',
    ]);
  });
  it('honours NODE_NO_WARNINGS and --no-warnings (argv or NODE_OPTIONS)', () => {
    expect(make({ NODE_NO_WARNINGS: '1' }).listener).toBeNull();
    expect(make({}, ['--no-warnings']).listener).toBeNull();
    expect(make({ NODE_OPTIONS: '--max-old-space-size=100 --no-warnings' }).listener).toBeNull();
  });
  it('prints stacks with --trace-warnings', () => {
    const { out, listener } = make({ NODE_OPTIONS: '--trace-warnings' });
    listener!(warning('MyWarning', 'x'));
    expect(out[0]).toMatch(/^\(node:42\) MyWarning: x\n {4}at /);
  });
});
