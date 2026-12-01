import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/core/config.ts';
import type { ModeDecision, PlanSpec } from '../../src/core/types.ts';
import { ExecutionStore } from '../../src/execution/store.ts';
import { buildBrief } from '../../src/orchestrator/brief.ts';
import { normalizePlan } from '../../src/orchestrator/graph.ts';
import { validateHandoff } from '../../src/orchestrator/handoff.ts';
import { task } from '../helpers/plan.ts';
import { tempProject } from '../helpers/tmp.ts';
import { ROOT } from './lib.ts';

/** Handoffs and shared state (practices 9 to 12): schema fixtures plus briefs built from the real store. No model. */
const FIX = join(ROOT, 'tests/practices/fixtures/handoff');
const decision: ModeDecision = { mode: 'SUBAGENT', teamSize: 2, reasons: [], factors: [], constraints: [] };
const GOAL = 'Fix the "login" bug — users on 2FA see a blank page.\nKeep the API stable; don\'t touch billing. ✓ $HOME `x`';

describe('Group C: handoffs and shared state', () => {
  let ctx: ReturnType<typeof tempProject>;
  let store: ExecutionStore;
  beforeEach(() => {
    ctx = tempProject();
    store = new ExecutionStore(ctx.rt.db);
  });
  afterEach(() => ctx.cleanup());
  const create = (p: PlanSpec) => store.createExecution({ plan: p, decision, budgetTokens: 1000, sessionId: 's1', baseCommit: null });
  const briefs = (p: PlanSpec, config = DEFAULT_CONFIG) => {
    const ex = create(p);
    return store.listTasks(ex.id).map((t) => buildBrief(ex, t, config));
  };
  const twoTasks = (goal?: string): PlanSpec => ({
    objective: 'Fix 2FA login',
    ...(goal !== undefined ? { goal } : {}),
    tasks: [task('A', { files: ['src/login.ts'], inputs: ['docs/auth.md'] }), task('R', { role: 'researcher', taskClass: 'research', files: [] })],
  });

  describe('P9: structured handoffs validated against a schema', () => {
    it('the valid fixture passes and every invalid fixture fails for its stated reason', () => {
      expect(validateHandoff(JSON.parse(readFileSync(join(FIX, 'valid.json'), 'utf8')))).toEqual([]);
      const bad = readdirSync(FIX).filter((f) => f.startsWith('invalid-'));
      expect(bad.length).toBeGreaterThanOrEqual(5);
      for (const f of bad) {
        const { expect: why, handoff } = JSON.parse(readFileSync(join(FIX, f), 'utf8')) as { expect: string; handoff: unknown };
        expect(validateHandoff(handoff).join('; '), f).toContain(why);
      }
    });

    it('every brief carries a schema valid handoff with all required fields', () => {
      for (const b of briefs(twoTasks(GOAL))) {
        expect(validateHandoff(b.handoff)).toEqual([]);
        expect(Object.keys(b.handoff).sort()).toEqual(['acceptance_criteria', 'constraints', 'context_budget_tokens', 'execution_id', 'expected_output', 'files_in_scope', 'goal', 'inputs', 'objective', 'role', 'status', 'task_id']);
      }
    });

    it('an invalid handoff is refused before dispatch', () => {
      const config = structuredClone(DEFAULT_CONFIG);
      config.context.defaultBudgetTokens = 100; // below the schema minimum
      expect(() => briefs(twoTasks(), config)).toThrow(/handoff\.schema\.json/);
    });
  });

  describe('P10: files as shared memory: paths and pointers, not contents', () => {
    it('briefs list owned files and inputs as paths and never inline file contents', () => {
      const secretish = 'UNIQUE_FILE_BODY_7f3a';
      writeFileSync(join(ctx.root, 'notes.md'), secretish);
      for (const b of briefs({ objective: 'x', tasks: [task('A', { files: ['notes.md'], inputs: ['notes.md'] })] })) {
        expect(b.prompt).toContain('- notes.md');
        expect(b.prompt).not.toContain(secretish);
        expect(b.prompt).toContain('kilamu context');
        expect(b.prompt.length).toBeLessThan(6000);
      }
    });
  });

  describe('P11: context budget per agent', () => {
    it('the handoff and the context command carry the configured budget', () => {
      for (const b of briefs(twoTasks())) {
        expect(b.handoff.context_budget_tokens).toBe(DEFAULT_CONFIG.context.defaultBudgetTokens);
        expect(b.prompt).toContain(`--budget ${DEFAULT_CONFIG.context.defaultBudgetTokens}`);
      }
      expect(briefs(twoTasks()).find((b) => b.taskId === 'R')!.handoff.files_in_scope).toEqual([]);
    });
  });

  describe('P12: the original user goal is preserved verbatim in every handoff', () => {
    it('survives plan normalisation, persistence and every brief byte for byte', () => {
      const p = normalizePlan({ objective: 'Fix 2FA login', goal: GOAL, tasks: [{ id: 'A', files: ['src/a.ts'], acceptance: [{ kind: 'file_exists', path: 'src/a.ts' }] }, { id: 'B', files: ['src/b.ts'], acceptance: [{ kind: 'file_exists', path: 'src/b.ts' }] }] }, { maxRetries: 1 });
      const all = briefs(p);
      expect(all).toHaveLength(2);
      for (const b of all) {
        expect(b.handoff.goal).toBe(GOAL);
        expect(b.prompt).toContain(`## Original user goal (verbatim)\n${GOAL}\n`);
      }
    });

    it('plans without a goal fall back to the objective, and a non string goal is rejected', () => {
      for (const b of briefs(twoTasks())) expect(b.handoff.goal).toBe('Fix 2FA login');
      expect(() => normalizePlan({ objective: 'x', goal: 42, tasks: [{ id: 'A', acceptance: ['ok'] }] }, { maxRetries: 1 })).toThrow(/goal/);
    });

    it('the orchestrate skill asks for the goal verbatim', () => {
      expect(readFileSync(join(ROOT, 'skills/orchestrate/SKILL.md'), 'utf8')).toMatch(/"goal".*verbatim|verbatim.*"goal"/);
    });
  });
});
