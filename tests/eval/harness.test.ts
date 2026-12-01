import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { bootstrapDiff, isTestOrDoc, loadTasks, median, outOfScope, wilson } from '../../eval/harness.ts';

describe('eval harness: scope check', () => {
  it('flags files outside the allowed prefixes and exact names', () => {
    expect(outOfScope(['src/a.js', 'README.md', 'package.json', 'test/x.js'], ['src/', 'README.md'])).toEqual(['package.json', 'test/x.js']);
  });
  it('treats a name without a trailing slash as an exact file, not a prefix', () => {
    expect(outOfScope(['srcx/a.js', 'src'], ['src'])).toEqual(['srcx/a.js']);
  });
  it('accepts an empty change set', () => {
    expect(outOfScope([], ['src/'])).toEqual([]);
  });
});

describe('eval harness: reference solution filter', () => {
  it('keeps source changes and drops tests and docs', () => {
    expect(isTestOrDoc('tests/unit/a.test.ts')).toBe(true);
    expect(isTestOrDoc('CHANGELOG.md')).toBe(true);
    expect(isTestOrDoc('docs/X.md')).toBe(true);
    expect(isTestOrDoc('src/core/paths.ts')).toBe(false);
  });
});

describe('eval harness: statistics', () => {
  it('wilson interval brackets the observed rate and stays in [0, 1]', () => {
    const [lo, hi] = wilson(9, 10);
    expect(lo).toBeLessThan(0.9);
    expect(hi).toBeGreaterThan(0.9);
    expect(hi).toBeLessThanOrEqual(1);
    expect(wilson(0, 10)[0]).toBeCloseTo(0, 10);
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
  it('median handles odd, even and empty input', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
  it('bootstrap CI contains the mean and is zero width for identical differences', () => {
    const same = bootstrapDiff([[0, 1], [0, 1], [0, 1]]);
    expect(same).toEqual({ mean: 1, lo: 1, hi: 1 });
    const mixed = bootstrapDiff([[0, 1], [1, 0], [0.5, 0.5], [0, 1]]);
    expect(mixed.lo).toBeLessThanOrEqual(mixed.mean);
    expect(mixed.hi).toBeGreaterThanOrEqual(mixed.mean);
  });
});

describe('eval harness: task definitions', () => {
  it('loads every dev task with a statement, a check and allowed paths', () => {
    const tasks = loadTasks('dev');
    expect(tasks.length).toBe(19);
    for (const t of tasks) {
      expect(t.check.length).toBeGreaterThan(0);
      expect(t.allowed.length).toBeGreaterThan(0);
      expect(t.statement.length).toBeGreaterThan(0);
      if (t.kind === 'git') expect(t.hiddenFromFix?.length).toBeGreaterThan(0);
    }
  });
  it('keeps the held-out split temporally after the dev split (no dev snapshot contains a held-out fix)', () => {
    const dev = loadTasks('dev').filter((t) => t.kind === 'git');
    const held = loadTasks('heldout');
    expect(held.length).toBe(7);
    // No held-out fix is an ancestor of (contained in) any dev task's starting snapshot.
    for (const h of held) {
      for (const d of dev) {
        const r = spawnSync('git', ['merge-base', '--is-ancestor', h.fix!, d.base!], { encoding: 'utf8' });
        expect(r.status, `${h.id} fix is inside ${d.id} base`).toBe(1);
      }
    }
  });
});
