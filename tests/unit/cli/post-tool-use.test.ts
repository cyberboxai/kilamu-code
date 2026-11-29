import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bashOutputCap, postToolUse } from '../../../src/cli/hooks.ts';
import { CoreApp } from '../../../src/core-app.ts';
import { openRuntime } from '../../../src/runtime.ts';

let root: string;
let app: CoreApp;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-ptu-'));
  app = new CoreApp(openRuntime({ root, create: true }));
  app.rt.config.context.compressToolOutput = true;
  app.rt.config.context.compressThresholdChars = 1_000;
});

afterEach(() => {
  app.close();
  rmSync(root, { recursive: true, force: true });
});

const big = Array.from({ length: 400 }, (_, i) => `row ${i} ok`).join('\n');
const payload = (resp: Record<string, unknown>) => ({ tool_name: 'Bash', tool_input: { command: 'node gen.js' }, tool_response: resp });

describe('PostToolUse Bash compression', () => {
  it('replaces output in the Bash output shape that Claude Code accepts', async () => {
    const r = await postToolUse(app, payload({ stdout: big, stderr: '', interrupted: false, isImage: false }));
    const out = JSON.parse(r.stdout!) as { hookSpecificOutput: { hookEventName: string; updatedToolOutput: Record<string, unknown> } };
    expect(out.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    const u = out.hookSpecificOutput.updatedToolOutput;
    expect(Object.keys(u).sort()).toEqual(['interrupted', 'isImage', 'stderr', 'stdout']);
    expect(u).toMatchObject({ stderr: '', interrupted: false, isImage: false });
    expect(u.stdout).toMatch(/\[Kilamu compressed \d+ chars of output; full text: kilamu artifact show a_[0-9a-f]+\]/);
    expect((u.stdout as string).length).toBeLessThan(big.length);
  });

  it('keeps the interrupted flag, and leaves small output and images untouched', async () => {
    const r = await postToolUse(app, payload({ stdout: big, interrupted: true }));
    expect(JSON.parse(r.stdout!).hookSpecificOutput.updatedToolOutput.interrupted).toBe(true);
    expect((await postToolUse(app, payload({ stdout: 'short' }))).stdout).toBeUndefined();
    expect((await postToolUse(app, payload({ stdout: big, isImage: true }))).stdout).toBeUndefined();
    app.rt.config.context.compressToolOutput = false;
    expect((await postToolUse(app, payload({ stdout: big }))).stdout).toBeUndefined();
  });

  it('leaves output at Claude Code\'s cap alone: the hook sees only its head, Claude Code keeps the full file', async () => {
    const capped = 'y'.repeat(30_000);
    expect((await postToolUse(app, payload({ stdout: capped }))).stdout).toBeUndefined();
    expect(bashOutputCap({})).toBe(30_000);
    expect(bashOutputCap({ BASH_MAX_OUTPUT_LENGTH: '80000' })).toBe(80_000);
    expect(bashOutputCap({ BASH_MAX_OUTPUT_LENGTH: '999999' })).toBe(150_000);
    expect(bashOutputCap({ BASH_MAX_OUTPUT_LENGTH: 'abc' })).toBe(30_000);
  });
});
