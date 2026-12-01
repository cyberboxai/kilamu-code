import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModeDecision } from '../../src/core/types.ts';
import { ExecutionStore } from '../../src/execution/store.ts';
import { mergeWriterBranches } from '../../src/execution/merge.ts';
import { MAX_CHAIN_LENGTH } from '../../src/orchestrator/limits.ts';
import { validatePlan } from '../../src/orchestrator/graph.ts';
import { preparePlan } from '../../src/orchestrator/planner.ts';
import { DEFAULT_CONFIG } from '../../src/core/config.ts';
import { plan, task } from '../helpers/plan.ts';
import { tempProject } from '../helpers/tmp.ts';
import { ROOT } from './lib.ts';

/** Parallelism rules (practices 5 to 8): mock plans, the real store, and real git worktrees. No model. */

describe('P5: parallel work only for independent tasks', () => {
  it('writers sharing a file are serialised and never run concurrently', () => {
    const p = preparePlan(plan([task('A', { files: ['src/shared.ts'] }), task('B', { files: ['src/shared.ts'] }), task('C', { files: ['src/c.ts'] })]), DEFAULT_CONFIG, { teamsAvailable: true });
    expect(p.serialized.map((s) => s.files)).toEqual([['src/shared.ts']]);
    for (const level of p.analysis.levels) expect(level.includes('A') && level.includes('B')).toBe(false);
    expect(p.decision.mode).not.toBe('TEAM');
  });

  it('independent read-only work (search, reviews) may fan out', () => {
    const ro = (id: string) => task(id, { role: 'researcher', taskClass: 'research', files: [], complexity: 'medium' });
    const p = preparePlan(plan([ro('R1'), ro('R2'), ro('R3')]), DEFAULT_CONFIG, { teamsAvailable: false });
    expect(p.decision.mode).toBe('SUBAGENT');
  });
});

describe.skipIf(process.platform === 'win32')('P6: parallel writers in their own worktrees; merge reports conflicts, never overwrites', () => {
  const repo = mkdtempSync(join(tmpdir(), 'kilamu-merge-'));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const g = (cwd: string, ...a: string[]) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const writer = (branch: string, file: string, text: string) => {
    const wt = join(repo, '..', `${branch}-${process.pid}`);
    g(repo, 'worktree', 'add', '-q', '-b', branch, wt);
    writeFileSync(join(wt, file), text);
    g(wt, 'add', file);
    g(wt, 'commit', '-q', '-m', `${branch} work`);
    return wt;
  };

  it('merges independent writers and aborts the conflicting one with its files listed', async () => {
    g(repo, 'init', '-q', '-b', 'main');
    // kilamu merge creates merge commits with the repo's own identity: CI runners have no global one.
    for (const [k, v] of [['user.email', 't@t'], ['user.name', 't'], ['commit.gpgsign', 'false']]) g(repo, 'config', k!, v!);
    writeFileSync(join(repo, 'shared.txt'), 'base\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-q', '-m', 'base');
    const wts = [writer('w1', 'a.txt', 'from w1\n'), writer('w2', 'shared.txt', 'from w2\n'), writer('w3', 'shared.txt', 'from w3\n')];
    try {
      const out = await mergeWriterBranches(repo, ['w1', 'w2', 'w3']);
      expect(out.map((o) => [o.branch, o.status])).toEqual([['w1', 'merged'], ['w2', 'merged'], ['w3', 'conflict']]);
      expect(out[2]!.conflicts).toEqual(['shared.txt']);
      // Nothing was silently overwritten: w2's content stands, no conflict markers, clean tree, no merge in progress.
      expect(readFileSync(join(repo, 'shared.txt'), 'utf8')).toBe('from w2\n');
      expect(g(repo, 'status', '--porcelain')).toBe('');
      expect(spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: repo }).status).not.toBe(0);
    } finally {
      for (const wt of wts) rmSync(wt, { recursive: true, force: true });
    }
  });

  it('refuses a dirty tree and unsafe branch names', async () => {
    await expect(mergeWriterBranches(repo, ['--upload-pack=x'])).rejects.toThrow(/safe branch/);
    writeFileSync(join(repo, 'shared.txt'), 'dirty\n');
    await expect(mergeWriterBranches(repo, ['w1'])).rejects.toThrow(/uncommitted/);
    g(repo, 'checkout', '-q', '--', 'shared.txt');
    expect((await mergeWriterBranches(repo, ['nope']))[0]!.status).toBe('error');
  });

  it('the orchestrate skill tells the lead how to isolate writers and merge', () => {
    const skill = readFileSync(join(ROOT, 'skills/orchestrate/SKILL.md'), 'utf8');
    expect(skill).toMatch(/isolation: "worktree"/);
    expect(skill).toMatch(/kilamu merge/);
  });
});

describe('P7: scale in breadth, not depth: chain length is capped', () => {
  const chain = (n: number) => Array.from({ length: n }, (_, i) => task(`T${i}`, { dependsOn: i ? [`T${i - 1}`] : [] }));
  it(`accepts a chain of ${MAX_CHAIN_LENGTH} and rejects ${MAX_CHAIN_LENGTH + 1}`, () => {
    expect(validatePlan(plan(chain(MAX_CHAIN_LENGTH))).filter((i) => i.severity === 'error')).toEqual([]);
    const bad = validatePlan(plan(chain(MAX_CHAIN_LENGTH + 1))).filter((i) => i.severity === 'error');
    expect(bad.map((i) => i.message).join()).toMatch(/chain of 13 tasks exceeds the maximum of 12/);
  });
  it('wide plans are not limited by the chain cap', () => {
    const wide = Array.from({ length: 40 }, (_, i) => task(`W${i}`));
    expect(validatePlan(plan(wide)).filter((i) => i.severity === 'error')).toEqual([]);
  });
});

describe('P8: concurrency cap with queueing', () => {
  let ctx: ReturnType<typeof tempProject>;
  let store: ExecutionStore;
  beforeEach(() => {
    ctx = tempProject();
    store = new ExecutionStore(ctx.rt.db);
  });
  afterEach(() => ctx.cleanup());

  it('never dispatches more than the cap; the rest wait in the queue', () => {
    const decision: ModeDecision = { mode: 'SUBAGENT', teamSize: 3, reasons: [], factors: [], constraints: [] };
    const ex = store.createExecution({ plan: plan(Array.from({ length: 6 }, (_, i) => task(`Q${i}`))), decision, budgetTokens: 1000, sessionId: 's1', baseCommit: null });
    const cap = 3;
    const first = store.nextTasks(ex.id, cap);
    expect(first.ready).toHaveLength(cap);
    for (const t of first.ready) store.startTask(ex.id, t.id, 'mock-agent', 'cp');
    const second = store.nextTasks(ex.id, cap);
    expect(second.ready).toHaveLength(0);
    expect(second.activeCount).toBe(cap);
    store.releaseTask(ex.id, first.ready[0]!.id, 'mock-agent', 'simulated rate limit: slot released, task requeued');
    expect(store.nextTasks(ex.id, cap).ready).toHaveLength(1);
  });

  it('the cap is bounded by config validation (1 to 8) and the skill covers rate limits', () => {
    expect(DEFAULT_CONFIG.execution.maxParallelAgents).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_CONFIG.execution.maxParallelAgents).toBeLessThanOrEqual(8);
    expect(readFileSync(join(ROOT, 'skills/orchestrate/SKILL.md'), 'utf8')).toMatch(/rate limit/);
  });
});
