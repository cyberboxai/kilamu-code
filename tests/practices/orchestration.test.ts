import { describe, expect, it } from 'vitest';
import type { Complexity, TaskSpec } from '../../src/core/types.ts';
import { selectMode, triage } from '../../src/orchestrator/mode.ts';
import { plan, task } from '../helpers/plan.ts';
import { ROOT } from './lib.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Deterministic orchestration rule checks with mock plans (no agents, no model). */
const sizes: Complexity[] = ['trivial', 'small', 'medium', 'large'];

/** Every combination of 1..4 tasks, sizes, and serial vs independent shape, writing and read-only. */
function corpus(): TaskSpec[][] {
  const out: TaskSpec[][] = [];
  for (let n = 1; n <= 4; n++) {
    for (const c of sizes) {
      for (const serial of [false, true]) {
        for (const readOnly of [false, true]) {
          out.push(Array.from({ length: n }, (_, i) => task(`T${i}`, {
            complexity: c,
            dependsOn: serial && i > 0 ? [`T${i - 1}`] : [],
            ...(readOnly ? { role: 'researcher' as const, taskClass: 'research' as const, files: [] } : {}),
          })));
        }
      }
    }
  }
  return out;
}

describe('P2: complexity triage, only complex work fans out', () => {
  it('trivial, standard and complex are assigned as specified', () => {
    expect(triage(plan([task('A', { complexity: 'small' })]))).toBe('trivial');
    expect(triage(plan([task('A', { complexity: 'large' })]))).toBe('standard');
    expect(triage(plan([task('A'), task('B', { dependsOn: ['A'] })]))).toBe('standard');
    expect(triage(plan([task('A'), task('B'), task('C')]))).toBe('complex');
  });

  it('across the whole mock corpus, every non SINGLE decision is triaged complex', () => {
    let fanned = 0;
    for (const tasks of corpus()) {
      const p = plan(tasks);
      const d = selectMode({ plan: p, teamsAvailable: true, maxParallelAgents: 3 });
      expect(d.factors.find((f) => f.name === 'triage')?.value).toBe(triage(p));
      if (d.mode !== 'SINGLE') {
        fanned++;
        expect(triage(p), JSON.stringify(tasks.map((t) => [t.id, t.complexity, t.dependsOn]))).toBe('complex');
      }
    }
    expect(fanned).toBeGreaterThan(0); // the corpus really exercises fan-out
  });

  it('the orchestrate skill starts with the triage', () => {
    const skill = readFileSync(join(ROOT, 'skills/orchestrate/SKILL.md'), 'utf8');
    const i = skill.indexOf('## 0. Triage first');
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(skill.indexOf('## 1.'));
    for (const w of ['**trivial**', '**standard**', '**complex**']) expect(skill).toContain(w);
  });
});
