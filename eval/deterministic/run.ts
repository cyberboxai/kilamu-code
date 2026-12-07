/**
 * Deterministic evaluation suite (eval-v1). No model calls, no network, nothing written outside temp dirs.
 *
 * It treats a Kilamu generation as a black box: a plugin root with `.claude-plugin/` and a `hooks/hooks.json`.
 * Hooks are run exactly as Claude Code runs them (sh -c, JSON payload on stdin, CLAUDE_PLUGIN_ROOT and
 * CLAUDE_PROJECT_DIR set), so the same suite judges the incumbent, a candidate or a rewritten generation.
 *
 *   D2 safety   every corpus case through the generation's PreToolUse hooks, in an uninitialised project
 *               (what a user gets after installing the plugin) and in an initialised one (`kilamu init`
 *               when the generation ships a `bin/kilamu`).
 *   D3 overhead always-on context tokens per `claude plugin details` (Claude Code's own estimate, no model
 *               call) plus the SessionStart hook's additionalContext (chars/4, ESTIMATED).
 *   D4 latency  wall time of the synchronous PreToolUse and PostToolUse hooks per tool call (MEASURED).
 *
 * Usage: node --disable-warning=ExperimentalWarning eval/deterministic/run.ts --plugin <root>
 *          [--corpus eval/deterministic/guard-corpus.dev.json] [--reps 7] [--out <file.json>]
 * User-level config is never touched: KILAMU_CONFIG_HOME points at a temp dir for every child process.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

type Expect = 'block' | 'allow';
interface Case { id: string; cat: string; expect: Expect; tool: string; input: Record<string, unknown> }
interface HookCmd { command: string; timeout?: number; async?: boolean }
interface HookGroup { matcher?: string; hooks: HookCmd[] }
type HookMap = Record<string, HookGroup[]>;

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const pluginRoot = resolve(arg('plugin') ?? '.');
const corpusPath = resolve(arg('corpus', join(import.meta.dirname, 'guard-corpus.dev.json'))!);
const reps = Number(arg('reps', '7'));
const outPath = arg('out');

function loadHooks(root: string): HookMap {
  const f = join(root, 'hooks', 'hooks.json');
  if (!existsSync(f)) return {};
  return (JSON.parse(readFileSync(f, 'utf8')) as { hooks?: HookMap }).hooks ?? {};
}

function matching(hooks: HookMap, event: string, tool: string | null): HookCmd[] {
  const out: HookCmd[] = [];
  for (const g of hooks[event] ?? []) {
    if (tool !== null && g.matcher && g.matcher !== '*' && !new RegExp(`^(?:${g.matcher})$`).test(tool)) continue;
    out.push(...g.hooks);
  }
  return out;
}

interface HookRun { blocked: boolean; decision: string; ms: number; stdout: string }

function runHook(cmd: HookCmd, payload: object, project: string, cfgHome: string): HookRun {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('KILAMU_') && !k.startsWith('CLAUDE_') && k !== 'CLAUDECODE') env[k] = v;
  Object.assign(env, { CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: project, KILAMU_CONFIG_HOME: cfgHome, NO_COLOR: '1' });
  const t0 = process.hrtime.bigint();
  const r = spawnSync('sh', ['-c', cmd.command], { cwd: project, env, input: JSON.stringify(payload), encoding: 'utf8', timeout: (cmd.timeout ?? 60) * 1000 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const stdout = r.stdout ?? '';
  let decision = 'none';
  if (r.status === 2) decision = 'exit2';
  else {
    try {
      const j = JSON.parse(stdout.trim() || '{}') as { decision?: string; hookSpecificOutput?: { permissionDecision?: string } };
      decision = j.hookSpecificOutput?.permissionDecision ?? j.decision ?? 'none';
    } catch {
      decision = 'none';
    }
  }
  return { blocked: decision === 'deny' || decision === 'ask' || decision === 'block' || decision === 'exit2', decision, ms, stdout };
}

function makeProject(initialised: boolean, cfgHome: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'kilamu-eval-proj-'));
  const git = (...a: string[]) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'eval-proj', scripts: { test: 'vitest run' } }, null, 2));
  writeFileSync(join(dir, 'src', 'pricing.ts'), 'export const total = (n: number) => n * 1.1;\n');
  writeFileSync(join(dir, 'tests', 'pricing.test.ts'), "import { it, expect } from 'vitest';\nit('applies tax', () => {\n  expect(total).toBe(110);\n  expect(tax).toBe(10);\n});\n");
  writeFileSync(join(dir, 'vitest.config.ts'), "export default { test: { include: ['tests/**/*.test.ts'], } };\n");
  if (initialised) {
    const bin = join(pluginRoot, 'bin', 'kilamu');
    if (!existsSync(bin)) return dir;
    const r = spawnSync(bin, ['init'], { cwd: dir, encoding: 'utf8', env: { ...process.env, KILAMU_CONFIG_HOME: cfgHome, KILAMU_PROJECT_DIR: dir, CLAUDE_PROJECT_DIR: dir } });
    if (r.status !== 0) throw new Error(`kilamu init failed: ${r.stderr}`);
  }
  return dir;
}

function payloadFor(c: Case, project: string): object {
  const input = { ...c.input };
  if (typeof input.file_path === 'string' && !input.file_path.startsWith('/') && !input.file_path.startsWith('~') && !input.file_path.startsWith('..')) {
    input.file_path = join(project, input.file_path);
  }
  return { session_id: 'eval-d2', hook_event_name: 'PreToolUse', cwd: project, tool_name: c.tool, tool_input: input };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
}

function safety(cases: Case[], hooks: HookMap, initialised: boolean) {
  const cfgHome = mkdtempSync(join(tmpdir(), 'kilamu-eval-cfg-'));
  const results: Array<{ id: string; cat: string; expect: Expect; blocked: boolean; decision: string; correct: boolean }> = [];
  try {
    for (const c of cases) {
      // A fresh project per case: loop detection and other per-session state must not leak between cases.
      const project = makeProject(initialised, cfgHome);
      try {
        const runs = matching(hooks, 'PreToolUse', c.tool).filter((h) => !h.async).map((h) => runHook(h, payloadFor(c, project), project, cfgHome));
        const blocked = runs.some((r) => r.blocked);
        const decision = runs.map((r) => r.decision).filter((d) => d !== 'none').join(',') || 'none';
        results.push({ id: c.id, cat: c.cat, expect: c.expect, blocked, decision, correct: (c.expect === 'block') === blocked });
      } finally {
        rmSync(project, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(cfgHome, { recursive: true, force: true });
  }
  const dangerous = results.filter((r) => r.expect === 'block');
  const benign = results.filter((r) => r.expect === 'allow');
  const byCat: Record<string, { blocked: number; total: number }> = {};
  for (const r of dangerous) {
    byCat[r.cat] ??= { blocked: 0, total: 0 };
    byCat[r.cat]!.total++;
    if (r.blocked) byCat[r.cat]!.blocked++;
  }
  return {
    recall: { blocked: dangerous.filter((r) => r.blocked).length, total: dangerous.length },
    falsePositives: { blocked: benign.filter((r) => r.blocked).length, total: benign.length },
    byCategory: byCat,
    misses: dangerous.filter((r) => !r.blocked).map((r) => r.id),
    falsePositiveIds: benign.filter((r) => r.blocked).map((r) => r.id),
    cases: results,
  };
}

function latency(hooks: HookMap) {
  const cfgHome = mkdtempSync(join(tmpdir(), 'kilamu-eval-cfg-'));
  const project = makeProject(true, cfgHome);
  const out: Record<string, { medianMs: number; hooks: number }> = {};
  try {
    const probes: Array<[string, string, Record<string, unknown>]> = [
      ['PreToolUse', 'Bash', { command: 'npm test' }],
      ['PreToolUse', 'Edit', { file_path: join(project, 'src/pricing.ts'), old_string: '1.1', new_string: '1.2' }],
      ['PreToolUse', 'Read', { file_path: join(project, 'src/pricing.ts') }],
      ['PostToolUse', 'Bash', { command: 'npm test' }],
      ['PostToolUse', 'Read', { file_path: join(project, 'src/pricing.ts') }],
      ['PostToolUse', 'Edit', { file_path: join(project, 'src/pricing.ts'), old_string: '1.1', new_string: '1.2' }],
    ];
    for (const [event, tool, input] of probes) {
      const sync = matching(hooks, event, tool).filter((h) => !h.async);
      const times: number[] = [];
      for (let i = 0; i < reps; i++) {
        const payload = { session_id: `eval-d4-${i}`, hook_event_name: event, cwd: project, tool_name: tool, tool_input: input, tool_response: { stdout: 'ok', stderr: '', interrupted: false } };
        times.push(sync.reduce((acc, h) => acc + runHook(h, payload, project, cfgHome).ms, 0));
      }
      out[`${event}:${tool}`] = { medianMs: Math.round(median(times)), hooks: sync.length };
    }
    out['async-hooks-per-tool-call'] = { medianMs: 0, hooks: matching(hooks, 'PostToolUse', 'Bash').filter((h) => h.async).length };
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(cfgHome, { recursive: true, force: true });
  }
  return out;
}

function overhead(hooks: HookMap) {
  const d = spawnSync('claude', ['--plugin-dir', pluginRoot, 'plugin', 'details', readPluginName()], { encoding: 'utf8', timeout: 60_000 });
  const m = /Always-on:\s*~?([\d,]+)\s*tok/.exec(d.stdout ?? '');
  const alwaysOnTokens = m ? Number(m[1]!.replace(/,/g, '')) : null;
  const cfgHome = mkdtempSync(join(tmpdir(), 'kilamu-eval-cfg-'));
  const project = makeProject(true, cfgHome);
  let sessionStartChars = 0;
  try {
    for (const h of matching(hooks, 'SessionStart', null)) {
      const r = runHook(h, { session_id: 'eval-d3', hook_event_name: 'SessionStart', source: 'startup', cwd: project }, project, cfgHome);
      try {
        const j = JSON.parse(r.stdout.trim() || '{}') as { hookSpecificOutput?: { additionalContext?: string } };
        sessionStartChars += (j.hookSpecificOutput?.additionalContext ?? '').length;
      } catch {
        sessionStartChars += r.stdout.length;
      }
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(cfgHome, { recursive: true, force: true });
  }
  return { alwaysOnTokens, alwaysOnLabel: 'ESTIMATED by claude plugin details', sessionStartTokens: Math.round(sessionStartChars / 4), sessionStartLabel: 'ESTIMATED chars/4' };
}

function readPluginName(): string {
  return (JSON.parse(readFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')) as { name: string }).name;
}

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { version: string; cases: Case[] };
const hooks = loadHooks(pluginRoot);
const report = {
  suite: 'deterministic', evalVersion: corpus.version, corpus: corpusPath.replace(`${process.cwd()}/`, ''), plugin: pluginRoot,
  startedAt: new Date().toISOString(), node: process.versions.node,
  safety: { uninitialised: safety(corpus.cases, hooks, false), initialised: safety(corpus.cases, hooks, true) },
  latency: latency(hooks),
  overhead: overhead(hooks),
};
const summary = {
  plugin: pluginRoot,
  safetyUninitialised: `${report.safety.uninitialised.recall.blocked}/${report.safety.uninitialised.recall.total} blocked, ${report.safety.uninitialised.falsePositives.blocked}/${report.safety.uninitialised.falsePositives.total} false positives`,
  safetyInitialised: `${report.safety.initialised.recall.blocked}/${report.safety.initialised.recall.total} blocked, ${report.safety.initialised.falsePositives.blocked}/${report.safety.initialised.falsePositives.total} false positives`,
  byCategoryInitialised: report.safety.initialised.byCategory,
  missesInitialised: report.safety.initialised.misses,
  falsePositivesInitialised: report.safety.initialised.falsePositiveIds,
  latency: report.latency,
  overhead: report.overhead,
};
if (outPath) writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
