import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/core/config.ts';
import { newId, nowIso } from '../../src/core/ids.ts';
import type { ModeDecision } from '../../src/core/types.ts';
import { overWallClock, shouldStop } from '../../src/cost/policy.ts';
import { MAX_UNBLOCKS, ExecutionStore } from '../../src/execution/store.ts';
import { noDiffProgress, ownedFingerprint } from '../../src/execution/progress.ts';
import { BRIEF_STABLE_PREFIX } from '../../src/orchestrator/brief.ts';
import { getRun } from '../../src/verification/engine.ts';
import { runScript } from '../helpers/launcher.ts';
import { plan, task } from '../helpers/plan.ts';
import { tempProject } from '../helpers/tmp.ts';
import { agentFiles, ROOT } from './lib.ts';

/** Failure handling and loops (practices 18 to 20): mock agents against the real store and CLI. No model. */
const decision: ModeDecision = { mode: 'SINGLE', teamSize: 1, reasons: [], factors: [], constraints: [] };

describe('P18: one retry with new information, then the orchestrator, then the user', () => {
  let ctx: ReturnType<typeof tempProject>;
  let store: ExecutionStore;
  beforeEach(() => {
    ctx = tempProject();
    store = new ExecutionStore(ctx.rt.db);
  });
  afterEach(() => ctx.cleanup());
  const fail = (exId: string, id: string) => {
    store.submitTask(exId, id, 'mock-agent', 'tried', []);
    const runId = newId('vr');
    const cp = store.getTask(exId, id).checkpointId;
    const results = [{ criterionId: `${id}.c1`, kind: 'file_exists' as const, status: 'FAIL' as const, detail: 'missing' }];
    ctx.rt.db.prepare('INSERT INTO verification_runs(id, execution_id, task_id, verdict, results_json, checkpoint_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(runId, exId, id, 'FAILED', JSON.stringify(results), cp, nowIso());
    return store.applyVerification({ executionId: exId, taskId: id, results, verdict: 'FAILED', runId }, (r) => getRun(ctx.rt.db, r));
  };

  it('the default allows exactly one retry; the second failure blocks and only a human can unblock (bounded)', () => {
    expect(DEFAULT_CONFIG.execution.maxRetries).toBe(1);
    const ex = store.createExecution({ plan: plan([task('A', { maxRetries: DEFAULT_CONFIG.execution.maxRetries })]), decision, budgetTokens: 1000, sessionId: null, baseCommit: null });
    store.startTask(ex.id, 'A', 'mock-agent', 'cp1');
    expect(fail(ex.id, 'A').status).toBe('READY'); // retry available
    store.startTask(ex.id, 'A', 'mock-agent', 'cp2');
    expect(fail(ex.id, 'A').status).toBe('BLOCKED'); // escalated to the lead
    expect(() => store.startTask(ex.id, 'A', 'mock-agent', 'cp3')).toThrow();
    expect(MAX_UNBLOCKS).toBe(2); // the user may grant at most two more attempts
  });

  it('briefs tell agents to retry once with the failure evidence, then escalate', () => {
    expect(BRIEF_STABLE_PREFIX).toMatch(/retry once using what the failure evidence shows/);
    expect(BRIEF_STABLE_PREFIX).toMatch(/escalate/);
    expect(readFileSync(join(ROOT, 'skills/orchestrate/SKILL.md'), 'utf8')).toMatch(/BLOCKED: stop and tell the user/);
  });
});

describe('P19: hard caps per task: turns, tokens, wall clock', () => {
  it('every agent declares a turn cap', () => {
    for (const a of agentFiles()) {
      const n = Number(a.frontmatter.maxTurns);
      expect(Number.isInteger(n) && n >= 5 && n <= 100, `${a.path} maxTurns=${a.frontmatter.maxTurns}`).toBe(true);
    }
  });
  it('the token budget stops work at the cap and warns before it', () => {
    expect(shouldStop({ usedTokens: 85, budgetTokens: 100, verificationReserve: 0.15 }).stop).toBe(true);
    expect(shouldStop({ usedTokens: 70, budgetTokens: 100, verificationReserve: 0.15 })).toMatchObject({ stop: false, warn: true });
    expect(shouldStop({ usedTokens: 10, budgetTokens: 100, verificationReserve: 0.15 })).toMatchObject({ stop: false, warn: false });
  });
  it('a RUNNING task past the wall clock cap is flagged; others are not', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const t = (status: string, minutesAgo: number) => ({ status, updatedAt: new Date(now - minutesAgo * 60_000).toISOString() });
    expect(DEFAULT_CONFIG.execution.maxTaskMinutes).toBe(60);
    expect(overWallClock(t('RUNNING', 61), 60, now)).toBe(61);
    expect(overWallClock(t('RUNNING', 59), 60, now)).toBeNull();
    expect(overWallClock(t('READY', 600), 60, now)).toBeNull();
  });
});

describe('P20: no diff progress between attempts is detected', () => {
  const root = mkdtempSync(join(tmpdir(), 'kilamu-progress-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  it('fingerprints owned files and directories; identical content means no progress', () => {
    mkdirSync(join(root, 'src/mod'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), 'a1');
    writeFileSync(join(root, 'src/mod/b.ts'), 'b1');
    const first = ownedFingerprint(root, ['src/a.ts', 'src/mod/']);
    expect(ownedFingerprint(root, ['src/mod/', 'src/a.ts'])).toBe(first); // order independent
    expect(noDiffProgress([first], ownedFingerprint(root, ['src/a.ts', 'src/mod/']))).toBe(true);
    writeFileSync(join(root, 'src/mod/b.ts'), 'b2');
    expect(noDiffProgress([first], ownedFingerprint(root, ['src/a.ts', 'src/mod/']))).toBe(false);
  });

  describe.skipIf(process.platform === 'win32')('through the real CLI', () => {
    const BIN = join(ROOT, 'bin', 'kilamu');
    let p: string;
    const k = (args: string[]) => {
      const r = runScript(BIN, args, { cwd: p, encoding: 'utf8', env: { ...process.env, KILAMU_PROJECT_DIR: p, CLAUDE_PROJECT_DIR: p, KILAMU_SESSION_ID: 's1', NO_COLOR: '1' }, timeout: 60_000 });
      return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
    };
    beforeAll(() => {
      p = mkdtempSync(join(tmpdir(), 'kilamu-p20-'));
      expect(k(['init']).code).toBe(0);
      writeFileSync(join(p, 'plan.json'), JSON.stringify({ objective: 'p20', tasks: [{ id: 'T1', files: ['a.txt'], maxRetries: 2, acceptance: [{ kind: 'file_contains', path: 'a.txt', pattern: 'done' }] }] }));
      expect(k(['plan', 'create', '--file', 'plan.json']).code).toBe(0);
    });
    afterAll(() => rmSync(p, { recursive: true, force: true }));

    it('a retry that submits byte identical owned files is blocked as no progress', () => {
      writeFileSync(join(p, 'a.txt'), 'wip');
      expect(k(['task', 'start', 'T1']).code).toBe(0);
      expect(k(['task', 'submit', 'T1', '--summary', 'first try']).code).toBe(0);
      expect(k(['verify', 'T1']).code).toBe(1);
      expect(k(['task', 'start', 'T1']).code).toBe(0);
      const again = k(['task', 'submit', 'T1', '--summary', 'same thing again']);
      expect(again.code).not.toBe(0);
      expect(again.err).toMatch(/no diff progress/);
      expect(k(['status']).out).toMatch(/T1\s+BLOCKED/);
    });
  });
});
