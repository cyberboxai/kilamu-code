import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { summarizeRunLogs, validateRunLog, type RunLog } from '../../src/observability/run-log.ts';
import { runScript } from '../helpers/launcher.ts';
import { ROOT } from './lib.ts';

/** Observability (practices 29 and 30): run log schema with fixture logs, a summariser, the real report. No model. */
const FIX = join(ROOT, 'tests/practices/fixtures/run-logs');
const load = (f: string) => JSON.parse(readFileSync(join(FIX, f), 'utf8')) as unknown;

describe('P29: structured logs per run', () => {
  it('valid fixture logs pass the schema; invalid ones fail for their stated reason', () => {
    const valid = readdirSync(FIX).filter((f) => f.startsWith('valid-'));
    expect(valid.length).toBeGreaterThanOrEqual(2);
    for (const f of valid) expect(validateRunLog(load(f)), f).toEqual([]);
    const bad = readdirSync(FIX).filter((f) => f.startsWith('invalid-'));
    expect(bad.length).toBeGreaterThanOrEqual(3);
    for (const f of bad) {
      const { expect: why, log } = load(f) as { expect: string; log: unknown };
      expect(validateRunLog(log).join('; '), f).toContain(why);
    }
  });

  it('P25: the summariser computes cost per task and per resolved task from the fixture logs', () => {
    const logs = readdirSync(FIX).filter((f) => f.startsWith('valid-')).sort().map((f) => load(f) as RunLog);
    // valid-1: 3 tasks, 2 verified, $0.90; valid-2: 2 tasks, 2 verified, $0.30; valid-3: cost unknown (excluded, reported).
    expect(summarizeRunLogs(logs)).toEqual({ runs: 3, tasks: 6, resolved: 5, cost_usd: 1.2, cost_per_task: 0.24, cost_per_resolved_task: 0.3, runs_without_cost: 1 });
    expect(summarizeRunLogs([])).toMatchObject({ runs: 0, cost_usd: null, cost_per_task: null, cost_per_resolved_task: null });
  });

  describe.skipIf(process.platform === 'win32')('kilamu report --json emits a schema valid run log', () => {
    const BIN = join(ROOT, 'bin', 'kilamu');
    let root: string;
    const k = (args: string[]) => {
      const r = runScript(BIN, args, { cwd: root, encoding: 'utf8', env: { ...process.env, KILAMU_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, KILAMU_SESSION_ID: 's1', NO_COLOR: '1' }, timeout: 60_000 });
      return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
    };
    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), 'kilamu-p29-'));
      expect(k(['init']).code).toBe(0);
      writeFileSync(join(root, 'plan.json'), JSON.stringify({ objective: 'p29', goal: 'Make a.txt, verbatim goal.', tasks: [{ id: 'T1', files: ['a.txt'], acceptance: [{ kind: 'file_exists', path: 'a.txt' }] }, { id: 'T2', files: ['b.txt'], acceptance: [{ kind: 'file_exists', path: 'b.txt' }] }] }));
      expect(k(['plan', 'create', '--file', 'plan.json']).code).toBe(0);
      writeFileSync(join(root, 'a.txt'), 'x');
      expect(k(['task', 'start', 'T1']).code).toBe(0);
      expect(k(['task', 'submit', 'T1', '--summary', 'made a']).code).toBe(0);
      expect(k(['verify', 'T1']).code).toBe(0);
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it('with agents, handoffs, steps with timings, tokens per agent and the outcome', () => {
      const r = k(['report', '--json']);
      expect(r.code).toBe(0);
      const log = (JSON.parse(r.out) as { runLog: RunLog }).runLog;
      expect(validateRunLog(log)).toEqual([]);
      expect(log.goal).toBe('Make a.txt, verbatim goal.');
      expect(log.outcome).toMatchObject({ total: 2, verified: 1 });
      const t1 = log.steps.find((s) => s.task_id === 'T1')!;
      expect(t1.status).toBe('VERIFIED');
      expect(t1.duration_ms).not.toBeNull();
      expect(log.handoffs.map((h) => h.task_id)).toEqual(['T1', 'T2']);
      expect(log.agents[0]!.tokens).toBeNull();
      expect(log.tokens_per_agent_note).toMatch(/UNAVAILABLE/);
    });

    it('P30: the text report names what was not verified and the cost per task', () => {
      const out = k(['report']).out;
      expect(out).toMatch(/Not verified: T2 \(READY\)/);
      expect(out).toMatch(/Cost per task:/);
    });
  });
});

describe('P30: final report format', () => {
  it('the orchestrate skill closes with the five sections in order', () => {
    const skill = readFileSync(join(ROOT, 'skills/orchestrate/SKILL.md'), 'utf8');
    const heads = ['What changed', 'Evidence', 'Not verified', 'Risks', 'Cost'].map((h) => skill.indexOf(`**${h}**`));
    expect(heads.every((i) => i > skill.indexOf('## 5. Close'))).toBe(true);
    expect([...heads].sort((a, b) => a - b)).toEqual(heads);
  });
});
