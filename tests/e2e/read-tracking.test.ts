import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runScript } from '../helpers/launcher.ts';

const REPO = resolve(import.meta.dirname, '..', '..');
const BIN = join(REPO, 'bin', 'kilamu');
const GATE = join(REPO, 'hooks', 'track-read.sh');
let root: string;
let outside: string;

const env = () => ({ ...process.env, KILAMU_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, CLAUDE_ENV_FILE: '', KILAMU_SESSION_ID: 's1' });
const k = (args: string[], stdin?: string) => runScript(BIN, args, { cwd: root, input: stdin, encoding: 'utf8', timeout: 60_000, env: env() });
const read = (file: string, extra: Record<string, unknown> = {}, tool = 'Read') =>
  JSON.stringify({ session_id: 's1', cwd: root, tool_name: tool, tool_input: { file_path: file, ...extra }, tool_response: {} });
const gate = (payload: string) => runScript(GATE, [], { cwd: root, input: payload, encoding: 'utf8', timeout: 60_000, env: env() });
const reads = () => (JSON.parse(k(['usage', '--json']).stdout) as { reads: Record<string, unknown> }).reads;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-reads-'));
  outside = mkdtempSync(join(tmpdir(), 'kilamu-outside-'));
  writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(outside, 'secret.txt'), 'x\n');
  expect(k(['init']).status).toBe(0);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('opt-in read tracking (ADR-017)', { timeout: 120_000 }, () => {
  it('is off by default: the gate exits without starting Node, nothing is recorded, usage says UNAVAILABLE', () => {
    const r = gate(read(join(root, 'a.ts')));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(reads()).toEqual({ label: 'UNAVAILABLE' });
    expect(k(['usage']).stdout).toMatch(/read tracking is off/);
  });

  it('records full and ranged reads, counts unchanged repeats, ignores other tools and files outside the project, and never changes the output', () => {
    expect(k(['config', 'set', 'context.trackReads', 'true']).status).toBe(0);
    const a = join(root, 'a.ts');
    for (const payload of [read(a), read(a)]) {
      const r = gate(payload);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(''); // record only: no updatedToolOutput, no context
    }
    writeFileSync(a, 'export const a = 2;\n');
    gate(read(a)); // changed content
    gate(read(a, { offset: 10, limit: 5 })); // a different key
    gate(read(join(outside, 'secret.txt')));
    gate(read(a, {}, 'Bash'));
    gate(read('relative/path.ts'));
    expect(reads()).toEqual({ label: 'MEASURED', files: 2, totalReads: 4, duplicateReads: 2, unchangedRepeats: 1 });
    expect(k(['usage']).stdout).toMatch(/4 total over 2 file\/range key\(s\); 2 repeat\(s\), 1 of unchanged content/);
  });
});
