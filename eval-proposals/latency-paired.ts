/**
 * PROPOSED for eval-v2 (needs the founder's approval); SUPPLEMENTARY, not part of the frozen eval-v1 and not a promotion gate. Paired hook latency across generations.
 *
 * eval-v1 measures each generation's hook latency in its own run, in an initialised project only. Under a
 * changing machine load that confounds the comparison, and it misses the fresh-install case (where the
 * incumbent's guard exits in the shell and costs almost nothing). This script runs every generation's
 * synchronous PreToolUse hooks for the same probe in rotation (round i runs A, B, C, then B, C, A, ...), so
 * load hits all generations alike, in a fresh and in an initialised project.
 *
 *   node eval-proposals/latency-paired.ts --plugin g0=<root> --plugin c3=<root> [--rounds 21] [--out f.json]
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Hook = { type: string; command: string; async?: boolean };
type Group = { matcher?: string; hooks: Hook[] };
const args = process.argv.slice(2);
const plugins = args.flatMap((a, i) => (a === '--plugin' ? [args[i + 1]!] : [])).map((s) => {
  const [name, root] = s.split('=');
  return { name: name!, root: root! };
});
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1]! : d;
};
const rounds = Number(opt('rounds', '21'));
if (plugins.length < 2) throw new Error('need at least two --plugin name=root');

const syncHooks = (root: string, tool: string): Hook[] => {
  const cfg = JSON.parse(readFileSync(join(root, 'hooks/hooks.json'), 'utf8')) as { hooks: Record<string, Group[]> };
  return (cfg.hooks.PreToolUse ?? []).filter((g) => !g.matcher || new RegExp(`^(?:${g.matcher})$`).test(tool)).flatMap((g) => g.hooks.filter((h) => h.type === 'command' && !h.async));
};

function project(initialised: boolean, root: string, cfgHome: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'kilamu-lat-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/pricing.ts'), 'export const rate = 1.1;\n');
  spawnSync('git', ['init', '-q'], { cwd: dir });
  if (initialised) {
    const r = spawnSync(join(root, 'bin/kilamu'), ['init'], { cwd: dir, encoding: 'utf8', env: { ...process.env, KILAMU_CONFIG_HOME: cfgHome, CLAUDE_PROJECT_DIR: dir, KILAMU_PROJECT_DIR: dir } });
    if (r.status !== 0) throw new Error(`kilamu init failed: ${r.stderr}`);
  }
  return dir;
}

function run(root: string, hooks: Hook[], dir: string, cfgHome: string, tool: string, input: unknown, i: number): number {
  const payload = JSON.stringify({ session_id: `lat-${i}`, hook_event_name: 'PreToolUse', cwd: dir, tool_name: tool, tool_input: input });
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: dir, KILAMU_CONFIG_HOME: cfgHome, KILAMU_DATA_DIR: '' };
  const t = performance.now();
  for (const h of hooks) spawnSync('sh', ['-c', h.command], { input: payload, cwd: dir, env, encoding: 'utf8', timeout: 30_000 });
  return performance.now() - t;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

const result: Record<string, unknown> = { suite: 'supplementary-latency-paired', note: 'not part of eval-v1', rounds, startedAt: new Date().toISOString(), plugins };
for (const initialised of [false, true]) {
  const cfgHome = mkdtempSync(join(tmpdir(), 'kilamu-lat-cfg-'));
  const dirs = plugins.map((p) => project(initialised, p.root, cfgHome));
  try {
    for (const [tool, input] of [['Bash', { command: 'npm test' }], ['Edit', { file_path: 'src/pricing.ts', old_string: '1.1', new_string: '1.2' }]] as const) {
      const times: number[][] = plugins.map(() => []);
      const hooks = plugins.map((p) => syncHooks(p.root, tool));
      for (let i = 0; i < rounds; i++) {
        for (let k = 0; k < plugins.length; k++) {
          const j = (i + k) % plugins.length;
          const fp = tool === 'Edit' ? { ...input, file_path: join(dirs[j]!, input.file_path) } : input;
          times[j]!.push(run(plugins[j]!.root, hooks[j]!, dirs[j]!, cfgHome, tool, fp, i));
        }
      }
      const key = `${initialised ? 'initialised' : 'fresh'}:${tool}`;
      const base = times[0]!;
      result[key] = Object.fromEntries(plugins.map((p, j) => {
        const diffs = times[j]!.map((t, i) => t - base[i]!);
        return [p.name, { medianMs: Math.round(median(times[j]!)), minMs: Math.round(Math.min(...times[j]!)), medianPairedDiffVsFirstMs: Math.round(median(diffs)) }];
      }));
      process.stderr.write(`${key} ${JSON.stringify(result[key])}\n`);
    }
  } finally {
    dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
    rmSync(cfgHome, { recursive: true, force: true });
  }
}
const out = opt('out', '');
if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
