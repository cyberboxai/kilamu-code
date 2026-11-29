/**
 * Start-up cost guard. Every `kilamu` process pays Node type stripping for each module it loads, and
 * hooks/statusline run far more often than CLI commands. These tests pin the *static* import graphs
 * of the hot entry points, so a stray static import cannot silently bring the whole CLI back.
 */
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '..', '..', '..', 'src');

/** Local modules reachable through static value imports (`import type` is erased and skipped). */
function staticGraph(entry: string): string[] {
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    const specs = [
      ...src.matchAll(/^(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"](\.[^'"]+\.ts)['"]/gm), // import x from / export * from
      ...src.matchAll(/^import\s+['"](\.[^'"]+\.ts)['"]/gm), // side-effect import
    ];
    for (const m of specs) walk(resolve(dirname(file), m[1]!));
  };
  walk(resolve(SRC, entry));
  return [...seen].map((f) => relative(SRC, f)).sort();
}

const HEAVY = [/^knowledge\//, /^memory\//, /^verification\//, /^context\//, /^cli\/(?:data|exec)-commands\.ts$/, /^app\.ts$/, /^cli\/statusline\.ts$/];

describe('static import graphs of hot entry points', () => {
  it.each(['cli.ts', 'cli/hook-gate.ts', 'cli/hooks.ts', 'core-app.ts'])('%s does not statically load command-only modules', (entry) => {
    const heavy = staticGraph(entry).filter((f) => HEAVY.some((re) => re.test(f)));
    expect(heavy).toEqual([]);
  });

  it('the statusline hot path loads no command-only modules', () => {
    const heavy = staticGraph('cli/statusline.ts').filter((f) => HEAVY.some((re) => re.test(f)) && f !== 'cli/statusline.ts');
    expect(heavy).toEqual([]);
  });

  it('keeps the CLI entry and the hook no-op path small', () => {
    expect(staticGraph('cli.ts').length).toBeLessThanOrEqual(10);
    expect(staticGraph('cli/hook-gate.ts').length).toBeLessThanOrEqual(8);
  });

  it('the fast-path event list equals the hook runner\'s handlers', async () => {
    const [{ HOOK_EVENTS }, { HANDLED_EVENTS }] = await Promise.all([import('../../../src/cli/hook-gate.ts'), import('../../../src/cli/hooks.ts')]);
    expect([...HOOK_EVENTS].sort()).toEqual([...HANDLED_EVENTS].sort());
  });
});
