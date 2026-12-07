import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { modelForTask } from '../../src/agents/roles.ts';
import { DEFAULT_CONFIG } from '../../src/core/config.ts';
import { estimateTokens } from '../../src/core/tokens.ts';
import type { ModeDecision, TaskClass } from '../../src/core/types.ts';
import { costReport, renderCostReport } from '../../src/cost/report.ts';
import type { UsageStore } from '../../src/cost/usage.ts';
import { ExecutionStore } from '../../src/execution/store.ts';
import { BRIEF_STABLE_PREFIX, buildBrief } from '../../src/orchestrator/brief.ts';
import { plan, task } from '../helpers/plan.ts';
import { tempProject } from '../helpers/tmp.ts';
import { agentFiles, ROOT, skillFiles } from './lib.ts';

/** Cost and efficiency (practices 22 to 25): routing table, prompt structure and size lint, cost math. No model. */

describe('P22: model routing table', () => {
  const route = (taskClass: TaskClass, complexity: 'small' | 'large' = 'small') => modelForTask({ role: 'developer', taskClass, complexity }, DEFAULT_CONFIG);
  it('cheap model for search, classification and summaries; strongest for architecture, security and hard debugging', () => {
    for (const c of ['classification', 'discovery', 'summarization'] as const) expect(route(c)).toBe('haiku');
    for (const c of ['architecture', 'security'] as const) expect(route(c)).toBe('opus');
    expect(route('implementation')).toBe('sonnet');
    expect(route('debugging', 'small')).toBe('sonnet');
    expect(route('debugging', 'large')).toBe('opus');
  });
  it('an explicit configured model is respected (the user knob wins over the hard debugging upgrade when stronger or inherit)', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.models.debugging = 'fable';
    expect(modelForTask({ role: 'developer', taskClass: 'debugging', complexity: 'large' }, cfg)).toBe('fable');
    cfg.models.debugging = 'inherit';
    expect(modelForTask({ role: 'developer', taskClass: 'debugging', complexity: 'large' }, cfg)).toBe('inherit');
  });
});

describe('P23: cache friendly structure: stable instructions first, variable content last', () => {
  let ctx: ReturnType<typeof tempProject>;
  beforeEach(() => (ctx = tempProject()));
  afterEach(() => ctx.cleanup());
  it('briefs for different tasks and executions start with the same byte identical prefix', () => {
    const store = new ExecutionStore(ctx.rt.db);
    const decision: ModeDecision = { mode: 'SUBAGENT', teamSize: 2, reasons: [], factors: [], constraints: [] };
    const a = store.createExecution({ plan: plan([task('A'), task('B', { role: 'researcher', taskClass: 'research', files: [] })], 'one'), decision, budgetTokens: 1000, sessionId: null, baseCommit: null });
    const b = store.createExecution({ plan: plan([task('Z')], 'two'), decision, budgetTokens: 1000, sessionId: null, baseCommit: null });
    const prompts = [...store.listTasks(a.id).map((t) => buildBrief(a, t, DEFAULT_CONFIG)), ...store.listTasks(b.id).map((t) => buildBrief(b, t, DEFAULT_CONFIG))].map((x) => x.prompt);
    for (const p of prompts) expect(p.startsWith(`${BRIEF_STABLE_PREFIX}\n`)).toBe(true);
    // The stable prefix holds no task specific value, and every variable section comes after it.
    expect(BRIEF_STABLE_PREFIX).not.toMatch(/ex_[a-z0-9]|\bT\d\b|--exec/);
    for (const p of prompts) for (const h of ['# Task', '## Original user goal', '## Commands']) expect(p.indexOf(h)).toBeGreaterThan(BRIEF_STABLE_PREFIX.length);
  });
  it('agent and skill prompts contain no variable content (dates, ids, templating)', () => {
    for (const f of [...agentFiles(), ...skillFiles()]) expect(f.body, f.path).not.toMatch(/\b20\d\d-\d\d-\d\d\b|\bex_[a-z0-9]{6,}|\{\{|\$\{/);
  });
});

/** Normalised sentences of a prompt (for duplicate detection). */
function sentences(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.toLowerCase().replace(/[`*_>#|-]/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((s) => s.split(' ').length >= 5);
}
function duplicates(text: string): string[] {
  const seen = new Set<string>();
  return sentences(text).filter((s) => (seen.has(s) ? true : (seen.add(s), false)));
}
/** "never <x y z>" and "always <x y z>" (or "must <x y z>") with the same three words contradict each other. */
function contradictions(text: string): string[] {
  const t = text.toLowerCase();
  const grab = (re: RegExp) => new Set([...t.matchAll(re)].map((m) => m[1]!));
  const neg = grab(/\b(?:never|do not|don't)\s+(\w+\s+\w+\s+\w+)/g);
  return [...grab(/\b(?:always|must)\s+(\w+\s+\w+\s+\w+)/g)].filter((p) => neg.has(p));
}

describe('P24: short, specific prompts without duplicate or contradictory instructions', () => {
  const BUDGET = { agent: 450, skill: 2_200, claudeMd: 2_000, brief: 600 };
  it('size budgets (local chars/4 token estimate)', () => {
    for (const a of agentFiles()) expect(estimateTokens(a.body), a.path).toBeLessThanOrEqual(BUDGET.agent);
    for (const s of skillFiles()) expect(estimateTokens(s.body), s.path).toBeLessThanOrEqual(BUDGET.skill);
    expect(estimateTokens(BRIEF_STABLE_PREFIX)).toBeLessThanOrEqual(BUDGET.brief);
    const claudeMd = join(ROOT, 'CLAUDE.md');
    if (existsSync(claudeMd)) expect(estimateTokens(readFileSync(claudeMd, 'utf8'))).toBeLessThanOrEqual(BUDGET.claudeMd);
  });
  it('no duplicate sentence inside any prompt, nor between an agent and the brief it receives', () => {
    for (const f of [...agentFiles(), ...skillFiles()]) expect(duplicates(f.body), f.path).toEqual([]);
    expect(duplicates(BRIEF_STABLE_PREFIX)).toEqual([]);
    for (const a of agentFiles()) expect(duplicates(`${a.body}\n${BRIEF_STABLE_PREFIX}`), a.path).toEqual([]);
  });
  it('no never/always contradiction inside any prompt', () => {
    for (const f of [...agentFiles(), ...skillFiles()]) expect(contradictions(f.body), f.path).toEqual([]);
    for (const a of agentFiles()) expect(contradictions(`${a.body}\n${BRIEF_STABLE_PREFIX}`), a.path).toEqual([]);
  });
  it('the lint catches bad fixtures', () => {
    expect(duplicates('Run the tests before you submit.\nSome other line here please.\nRun the tests before you submit.')).toHaveLength(1);
    expect(contradictions('Always edit the test files. Never edit the test files.')).toEqual(['edit the test']);
    expect(estimateTokens('x'.repeat(4 * (BUDGET.agent + 1)))).toBeGreaterThan(BUDGET.agent);
  });
});

describe('P25: cost per task and per resolved task in every run summary', () => {
  const usage = (costUsd: number | null, tokens: number | null) => ({
    deltaSince: () => ({ samples: 3, costUsd, inputTokens: tokens, outputTokens: tokens === null ? null : 0 }),
  }) as unknown as UsageStore;
  it('divides measured cost by all tasks and by verified tasks', () => {
    const r = costReport({ usage: usage(1.2, 6000), sessionId: 's', executionStartedAt: '2026-01-01T00:00:00Z', verifiedTasks: 2, totalTasks: 4 });
    expect(r.costPerTask.value).toBeCloseTo(0.3);
    expect(r.costPerVerifiedTask.value).toBeCloseTo(0.6);
    expect(r.tokensPerTask.value).toBe(1500);
    const text = renderCostReport(r);
    expect(text).toMatch(/Cost per task: \$0\.3000/);
    expect(text).toMatch(/Cost per verified task: \$0\.6000/);
  });
  it('reports UNAVAILABLE rather than guessing', () => {
    const r = costReport({ usage: usage(null, null), sessionId: 's', executionStartedAt: '2026-01-01T00:00:00Z', verifiedTasks: 0, totalTasks: 3 });
    expect(r.costPerTask.value).toBeNull();
    expect(renderCostReport(r)).toMatch(/Cost per task: UNAVAILABLE/);
  });
});

describe('Thin surface: Kilamu skills are slash commands the user starts', () => {
  // In the 70-trial A/B benchmark the model never chose a Kilamu skill on its own (0/35), while every skill
  // description cost context in every session. User-invoked skills keep their full behaviour behind /kilamu-code:<name>.
  it('every skill is user-invoked only, so its description is not loaded into every session', () => {
    const skills = skillFiles();
    expect(skills.length).toBeGreaterThan(0);
    for (const s of skills) expect(s.frontmatter['disable-model-invocation'], s.path).toBe('true');
  });
  it('the SessionStart hint is off by default', () => {
    expect(DEFAULT_CONFIG.hints.sessionStart).toBe(false);
  });
  it('no text injected for the model tells it to invoke a skill it is not allowed to invoke', () => {
    const injected = ['src/cli/hooks.ts', 'src/execution/recovery.ts'].map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
    for (const s of skillFiles()) {
      const name = s.frontmatter.name!;
      expect(injected, name).not.toMatch(new RegExp(`(use|invoke) the \`?kilamu-code:${name}\`? skill`));
    }
  });
});
