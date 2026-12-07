import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENGAGEMENT_HINT } from '../../src/cli/hooks.ts';
import { runScript } from '../helpers/launcher.ts';
import { plan as makePlan, task } from '../helpers/plan.ts';

const BIN = resolve(import.meta.dirname, '..', '..', 'bin', 'kilamu');
let root: string;

function k(args: string[], stdin?: string): { code: number | null; out: string; err: string } {
  const r = runScript(BIN, args, {
    cwd: root, input: stdin, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, KILAMU_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, CLAUDE_ENV_FILE: '' },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr };
}
const sessionStart = (sid: string, source = 'startup') => k(['hook', 'session-start'], JSON.stringify({ session_id: sid, source, cwd: root }));
const context = (out: string): string => (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-hint-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('SessionStart engagement hint', { timeout: 120_000 }, () => {
  it('stays silent in a project that was never initialised', () => {
    const r = sessionStart('s0');
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
  });

  it('when switched on, names the slash commands the model may suggest (and when not to)', () => {
    expect(k(['init']).code).toBe(0);
    expect(k(['config', 'set', 'hints.sessionStart', 'true']).code).toBe(0);
    for (const source of ['startup', 'resume', 'clear', 'compact']) {
      const r = sessionStart('s1', source);
      expect(r.code).toBe(0);
      expect(context(r.out)).toBe(ENGAGEMENT_HINT);
    }
    expect(ENGAGEMENT_HINT).toMatch(/\/kilamu-code:orchestrate/);
    expect(ENGAGEMENT_HINT).toMatch(/Do not suggest Kilamu for small single-file edits/);
    // The skills are user-invoked only, so the hint must not tell the model to invoke one itself.
    expect(ENGAGEMENT_HINT).not.toMatch(/\binvoke\b|\buse `kilamu-code:/);
    expect(ENGAGEMENT_HINT.length).toBeLessThan(600); // stays a cheap hint
  });

  it('is off by default: the model gets nothing, the user still sees the banner', () => {
    expect(k(['init']).code).toBe(0);
    const r = sessionStart('s2');
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out) as { hookSpecificOutput?: unknown; systemMessage?: string };
    expect(out.hookSpecificOutput).toBeUndefined(); // nothing for the model
    expect(out.systemMessage).toMatch(/^Kilamu Code v/); // the user still sees the banner
    expect(k(['config', 'set', 'hints.sessionStart', '"no"']).code).not.toBe(0);
  });

  it('gives the execution orientation instead of the hint while an execution is active', () => {
    expect(k(['init']).code).toBe(0);
    const plan = JSON.stringify(makePlan([task('T1', { files: ['a.txt'], acceptance: [{ id: 'T1.c1', kind: 'file_exists', path: 'a.txt' }] })], 'demo'));
    writeFileSync(join(root, 'plan.json'), plan);
    const created = k(['plan', 'create', '--file', 'plan.json']);
    expect(created.code, created.err).toBe(0);
    const r = sessionStart('s3');
    expect(r.code).toBe(0);
    const text = context(r.out);
    expect(text).not.toBe(ENGAGEMENT_HINT);
    expect(text).toMatch(/Kilamu/);
  });
});
