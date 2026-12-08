// Candidate vs incumbent (G0) comparison for the combined cycle 4 dev run, using the frozen harness's bootstrap. Not part of the evaluator.
// Usage: node eval/results/cycle4-vs-g0.ts eval/results/cycle4-dev-haiku-combined.json
import { readFileSync } from 'node:fs';
import { bootstrapDiff, median } from '../harness.ts';
const d = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { trials: Array<{ task: string; arm: string; pass: boolean; costUsd: number | null }> };
const base = 'plugin@kilamu-before-self-improvement';
const tasks = [...new Set(d.trials.map((t) => t.task))];
const rate = (task: string, arm: string) => { const x = d.trials.filter((t) => t.task === task && t.arm === arm); return x.filter((t) => t.pass).length / x.length; };
const cost = (task: string, arm: string) => median(d.trials.filter((t) => t.task === task && t.arm === arm && t.costUsd != null).map((t) => t.costUsd!)) ?? 0;
for (const arm of ['plugin@self-improve/c3-guard-fast-start', 'plugin@self-improve/c5-thin-surface']) {
  const p = bootstrapDiff(tasks.map((t) => [rate(t, base), rate(t, arm)] as [number, number]));
  const c = bootstrapDiff(tasks.map((t) => [cost(t, base), cost(t, arm)] as [number, number]));
  console.log(`${arm} vs G0: pass ${(p.mean * 100).toFixed(1)} pts [${(p.lo * 100).toFixed(1)}, ${(p.hi * 100).toFixed(1)}]; median cost/task ${c.mean.toFixed(4)} [${c.lo.toFixed(4)}, ${c.hi.toFixed(4)}]`);
}
