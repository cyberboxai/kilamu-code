import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId, nowIso } from '../../src/core/ids.ts';
import type { ModeDecision } from '../../src/core/types.ts';
import { ExecutionStore } from '../../src/execution/store.ts';
import { BRIEF_STABLE_PREFIX } from '../../src/orchestrator/brief.ts';
import { validatePlan } from '../../src/orchestrator/graph.ts';
import { getRun } from '../../src/verification/engine.ts';
import { runScript } from '../helpers/launcher.ts';
import { plan, task } from '../helpers/plan.ts';
import { tempProject } from '../helpers/tmp.ts';
import { agentFiles, ROOT, toolsOf } from './lib.ts';

/** Verification and reliability (practices 13 to 17): the real store and CLI, no model. */
const decision: ModeDecision = { mode: 'SINGLE', teamSize: 1, reasons: [], factors: [], constraints: [] };

describe('store level rules', () => {
  let ctx: ReturnType<typeof tempProject>;
  let store: ExecutionStore;
  beforeEach(() => {
    ctx = tempProject();
    store = new ExecutionStore(ctx.rt.db);
  });
  afterEach(() => ctx.cleanup());
  const run = (exId: string, taskId: string, verdict: 'VERIFIED' | 'FAILED', checkpointId: string | null) => {
    const runId = newId('vr');
    const results = [{ criterionId: `${taskId}.c1`, kind: 'file_exists' as const, status: verdict === 'VERIFIED' ? 'PASS' as const : 'FAIL' as const, detail: 'x' }];
    ctx.rt.db.prepare('INSERT INTO verification_runs(id, execution_id, task_id, verdict, results_json, checkpoint_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(runId, exId, taskId, verdict, JSON.stringify(results), checkpointId, nowIso());
    return { executionId: exId, taskId, results, verdict, runId };
  };

  it('P14: nothing is done without evidence: VERIFIED only through a persisted, passing verification run', () => {
    const ex = store.createExecution({ plan: plan([task('A')]), decision, budgetTokens: 1000, sessionId: null, baseCommit: null });
    store.startTask(ex.id, 'A', 'dev', 'cp1');
    expect(() => store.transition(ex.id, 'A', 'VERIFIED', 'dev', 'trust me')).toThrow(/kilamu verify/);
    store.submitTask(ex.id, 'A', 'dev', 'done', []);
    expect(() => store.applyVerification({ executionId: ex.id, taskId: 'A', results: [], verdict: 'VERIFIED', runId: 'vr_forged' }, (id) => getRun(ctx.rt.db, id))).toThrow(/not found/);
    expect(store.getTask(ex.id, 'A').status).not.toBe('VERIFIED');
  });

  it('P17: a checkpoint per attempt; verification of another attempt is refused', () => {
    const ex = store.createExecution({ plan: plan([task('A', { maxRetries: 1 })]), decision, budgetTokens: 1000, sessionId: null, baseCommit: null });
    expect(store.startTask(ex.id, 'A', 'dev', 'cp-attempt-1').checkpointId).toBe('cp-attempt-1');
    store.submitTask(ex.id, 'A', 'dev', 'done', []);
    expect(() => store.applyVerification(run(ex.id, 'A', 'VERIFIED', 'cp-old'), (id) => getRun(ctx.rt.db, id))).toThrow(/different attempt/);
    expect(store.applyVerification(run(ex.id, 'A', 'FAILED', 'cp-attempt-1'), (id) => getRun(ctx.rt.db, id)).status).toBe('READY');
    expect(store.startTask(ex.id, 'A', 'dev', 'cp-attempt-2').checkpointId).toBe('cp-attempt-2');
  });
});

describe('P15: deterministic checks gate; LLM or human review only complements', () => {
  it('a task whose only criteria are attestations is rejected at plan time', () => {
    const issues = validatePlan(plan([task('A', { acceptance: [{ id: 'A.c1', kind: 'attestation', description: 'looks right' }] })]));
    expect(issues.filter((i) => i.severity === 'error').map((i) => i.message).join()).toMatch(/deterministic criterion/);
  });
  it('attestation next to a deterministic criterion is accepted', () => {
    const issues = validatePlan(plan([task('A', { acceptance: [{ id: 'A.c1', kind: 'file_exists', path: 'a' }, { id: 'A.c2', kind: 'attestation', description: 'reviewed' }] })]));
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
});

describe('P16: reproduce before fixing', () => {
  it('every brief carries the reproduce first rule, and the investigate skill reproduces before confirming a fix', () => {
    expect(BRIEF_STABLE_PREFIX).toMatch(/reproduce it first/);
    const skill = readFileSync(join(ROOT, 'skills/investigate/SKILL.md'), 'utf8');
    const rep = skill.indexOf('Reproduce');
    expect(rep).toBeGreaterThan(0);
    expect(rep).toBeLessThan(skill.indexOf('Confirm the root cause'));
  });
});

describe('P13: whoever writes code never approves it', () => {
  it('reviewer agents are read-only', () => {
    for (const a of agentFiles().filter((f) => /review|verif/.test(f.frontmatter.name!))) {
      expect(toolsOf(a).filter((t) => ['Edit', 'Write', 'NotebookEdit'].includes(t)), a.path).toEqual([]);
    }
  });

  describe.skipIf(process.platform === 'win32')('through the real CLI', () => {
    const BIN = join(ROOT, 'bin', 'kilamu');
    let root: string;
    const k = (args: string[]) => {
      const r = runScript(BIN, args, { cwd: root, encoding: 'utf8', env: { ...process.env, KILAMU_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root, KILAMU_SESSION_ID: 's1', NO_COLOR: '1' }, timeout: 60_000 });
      return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
    };
    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), 'kilamu-p13-'));
      expect(k(['init']).code).toBe(0);
      writeFileSync(join(root, 'plan.json'), JSON.stringify({ objective: 'p13', tasks: [{ id: 'T1', files: ['a.txt'], acceptance: [{ kind: 'file_exists', path: 'a.txt' }, { kind: 'attestation', description: 'reviewed' }] }] }));
      expect(k(['plan', 'create', '--file', 'plan.json']).code).toBe(0);
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it('the author cannot attest; a different reviewer can, and only with the deterministic check passing', () => {
      expect(k(['task', 'start', 'T1', '--owner', 'dev1']).code).toBe(0);
      expect(k(['task', 'submit', 'T1', '--summary', 'did it']).code).toBe(0);
      const self = k(['verify', 'T1', '--attest', 'T1.c2=fine', '--as', 'dev1']);
      expect(self.code).toBe(1);
      expect(self.err).toMatch(/cannot attest its own work/);
      // Reviewer attests, but a.txt does not exist: the deterministic criterion still fails the task.
      expect(k(['verify', 'T1', '--attest', 'T1.c2=diff read', '--as', 'reviewer']).code).toBe(1);
      expect(k(['task', 'start', 'T1', '--owner', 'dev1']).code).toBe(0);
      writeFileSync(join(root, 'a.txt'), 'x');
      expect(k(['task', 'submit', 'T1', '--summary', 'fixed']).code).toBe(0);
      expect(k(['verify', 'T1', '--attest', 'T1.c2=diff read', '--as', 'reviewer']).code).toBe(0);
    });
  });
});
