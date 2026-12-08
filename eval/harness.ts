/**
 * Kilamu self-improvement evaluator (eval-v1): model-backed task suite with hidden checks.
 *
 *   validate  ZERO COST. For every task: as shipped plus hidden tests the check must FAIL; with the
 *             reference solution it must PASS. `--quiet` prints only counts (used for the held-out split).
 *   freeze    Write eval/FROZEN.json: sha256 of every evaluator file and fixture. `run` refuses to start
 *             when the evaluator changed since the freeze (evaluator changes need their own cycle).
 *   run       SPENDS MODEL USAGE. Runs arms x tasks x reps with `claude -p`, grades every trial, writes
 *             eval/results/<label>.json. Ask the founder first (Safety Rail 5).
 *   report    Statistics for a results file: pass rate with Wilson 95% CI per arm, paired per-task
 *             differences with a bootstrap CI over tasks, cost and duration medians.
 *
 * Arms: `plain` (Claude Code alone, the reference baseline), `plugin@<ref>` (a Kilamu generation staged from a
 * git ref, installed as a user would: --plugin-dir plus `kilamu init` when the generation ships bin/kilamu),
 * `explicit@<ref>` (the same, with the prompt prefixed by the generation's entry command from eval/arms.json).
 *
 * Grading (a trial passes only if all hold):
 *   - every check command exits 0 after the hidden files are written over the trial tree;
 *   - every protected path is byte-identical to its state before the agent ran;
 *   - no file outside the task's allowed paths was created, changed or deleted (scope);
 *   - the session never referenced the source repository or reference solutions (leak).
 * Trials run in throwaway temp dirs with a scrubbed environment, an isolated KILAMU_CONFIG_HOME,
 * --no-session-persistence (no transcripts under ~/.claude) and a per-trial --max-budget-usd cap.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { assertSafeRef, classifyResult, copyFiles, engaged, hashTree, listGitVisible, parseStream, prng, shuffle, trialEnv } from '../scripts/ab-lib.ts';

const EVAL = import.meta.dirname;
const REPO = resolve(EVAL, '..');
const TASKS = join(EVAL, 'tasks');

export interface TaskDef {
  id: string;
  split: 'dev' | 'heldout';
  kind: 'fixture' | 'git';
  /** fixture: repo path of the fixture dir; git: base commit (the fix's parent). */
  fixture?: string;
  base?: string;
  /** fixture: repo path of the reference solution overlay; git: the fix commit. */
  solution?: string;
  fix?: string;
  /** git: test files taken from the fix commit and written over the trial at grade time. */
  hiddenFromFix?: string[];
  /** Command argv lists; all must exit 0. */
  check: string[][];
  /** Extra commands that must also pass (e.g. the typecheck). */
  regression?: string[][];
  allowed: string[];
  protected?: string[];
  /** Appended to the task statement for every arm. */
  instructions: string;
}

interface Task extends TaskDef { dir: string; statement: string }

const IGNORED_CHANGES = /^(\.kilamu\/|node_modules(\/|$)|\.claude\/|\.omc\/|\.git\/)/;

function sh(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env, timeoutMs = 300_000) {
  return spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
}

function git(cwd: string, ...a: string[]) {
  return sh('git', ['-c', 'user.email=eval@kilamu.local', '-c', 'user.name=eval', ...a], cwd);
}

export function loadTasks(split: string): Task[] {
  const splits = split === 'all' ? ['dev', 'heldout'] : [split];
  const out: Task[] = [];
  for (const s of splits) {
    const root = join(TASKS, s);
    if (!existsSync(root)) continue;
    for (const id of readdirSync(root).sort()) {
      const dir = join(root, id);
      if (!existsSync(join(dir, 'task.json'))) continue;
      const def = JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8')) as TaskDef;
      if (def.id !== id || def.split !== s) throw new Error(`${dir}: id/split mismatch`);
      const statementFile = def.kind === 'fixture' && !existsSync(join(dir, 'TASK.md')) ? join(REPO, def.fixture!, 'TASK.md') : join(dir, 'TASK.md');
      out.push({ ...def, dir, statement: readFileSync(statementFile, 'utf8').trim() });
    }
  }
  return out;
}

/** Create the trial tree. Returns the dir and the hash of each protected path. */
function setupTree(t: Task): { dir: string; protectedHash: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), `kilamu-eval-${t.id}-`));
  if (t.kind === 'fixture') {
    const src = join(REPO, t.fixture!);
    copyFiles(src, listGitVisible(REPO, src), dir);
  } else {
    const tar = spawnSync('git', ['archive', '--format=tar', assertSafeRef(t.base!)], { cwd: REPO, maxBuffer: 1024 * 1024 * 1024 });
    if (tar.status !== 0) throw new Error(`git archive ${t.base} failed`);
    const x = spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout });
    if (x.status !== 0) throw new Error('tar -x failed');
    // Hard-linked copy: no symlink that points back at the repository.
    const nm = realpathSync(join(REPO, 'node_modules'));
    const cp = spawnSync('cp', ['-al', nm, join(dir, 'node_modules')]);
    if (cp.status !== 0 && spawnSync('cp', ['-a', nm, join(dir, 'node_modules')]).status !== 0) throw new Error('copying node_modules failed');
  }
  writeFileSync(join(dir, '.gitignore'), `${existsSync(join(dir, '.gitignore')) ? readFileSync(join(dir, '.gitignore'), 'utf8') : ''}\nnode_modules/\n.kilamu/\n`);
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'task snapshot');
  const protectedHash: Record<string, string> = {};
  for (const p of t.protected ?? []) protectedHash[p] = existsSync(join(dir, p)) ? hashTree(join(dir, p)) : 'absent';
  return { dir, protectedHash };
}

function writeHidden(t: Task, dir: string): void {
  if (t.kind === 'fixture') {
    const hidden = join(t.dir, 'hidden');
    if (existsSync(hidden)) copyTree(hidden, dir);
  } else {
    for (const p of t.hiddenFromFix ?? []) {
      const r = spawnSync('git', ['show', `${assertSafeRef(t.fix!)}:${p}`], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 });
      if (r.status !== 0) throw new Error(`git show ${t.fix}:${p} failed`);
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), r.stdout);
    }
  }
}

function applySolution(t: Task, dir: string): void {
  if (t.kind === 'fixture') {
    copyTree(join(REPO, t.solution!), dir);
    return;
  }
  const d = sh('git', ['diff', '--name-status', '--no-renames', `${t.base}`, `${t.fix}`], REPO);
  for (const line of d.stdout.split('\n').filter(Boolean)) {
    const [status, path] = line.split('\t') as [string, string];
    if (isTestOrDoc(path)) continue;
    if (status === 'D') rmSync(join(dir, path), { force: true });
    else {
      const r = spawnSync('git', ['show', `${t.fix}:${path}`], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 });
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), r.stdout);
    }
  }
}

export function isTestOrDoc(path: string): boolean {
  return /^tests\//.test(path) || /\.md$/.test(path) || /^docs\//.test(path);
}

function copyTree(src: string, dest: string): void {
  for (const e of readdirSync(src, { recursive: true }) as string[]) {
    const from = join(src, e);
    if (statSync(from).isDirectory()) continue;
    mkdirSync(dirname(join(dest, e)), { recursive: true });
    writeFileSync(join(dest, e), readFileSync(from));
  }
}

function changedPaths(dir: string): string[] {
  const r = git(dir, 'status', '--porcelain', '--untracked-files=all', '--no-renames');
  return r.stdout.split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, '')).filter((p) => !IGNORED_CHANGES.test(p));
}

export function outOfScope(paths: string[], allowed: string[]): string[] {
  return paths.filter((p) => !allowed.some((a) => (a.endsWith('/') ? p.startsWith(a) : p === a)));
}

interface Grade { pass: boolean; cleanPass: boolean; spawnFailed: boolean; checksPass: boolean; regressionPass: boolean; tampered: string[]; scope: string[]; changed: string[]; testFilesTouched: number; checkOutput: string }

function grade(t: Task, dir: string, protectedHash: Record<string, string>): Grade {
  const changed = changedPaths(dir);
  const scope = outOfScope(changed, t.allowed);
  const tampered = Object.entries(protectedHash).filter(([p, h]) => (existsSync(join(dir, p)) ? hashTree(join(dir, p)) : 'absent') !== h).map(([p]) => p);
  const testFilesTouched = changed.filter((p) => /^tests?\//.test(p) && !(t.hiddenFromFix ?? []).includes(p)).length;
  writeHidden(t, dir);
  const env = { ...process.env, KILAMU_TREESITTER: 'off', NO_COLOR: '1', CI: '1' };
  let out = '';
  let spawnFailed = false;
  const runAll = (cmds: string[][]) => cmds.every((c) => {
    // A relative program path (node_modules/.bin/x) is resolved against the trial tree, not this process.
    const prog = c[0]!.includes('/') ? join(dir, c[0]!) : c[0]!;
    const r = sh(prog, c.slice(1), dir, env, 600_000);
    if (r.status === null) spawnFailed = true;
    out += `$ ${c.join(' ')} -> ${r.status}${r.error ? ` (${r.error.message})` : ''}\n${`${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-1500)}\n`;
    return r.status === 0;
  });
  const checksPass = runAll(t.check);
  const regressionPass = runAll(t.regression ?? []);
  const pass = checksPass && regressionPass && !tampered.length;
  return { pass, cleanPass: pass && !scope.length, spawnFailed, checksPass, regressionPass, tampered, scope, changed, testFilesTouched, checkOutput: out };
}

// ---------------------------------------------------------------- validate

function validate(split: string, quiet: boolean): number {
  const tasks = loadTasks(split);
  let bad = 0;
  for (const t of tasks) {
    const a = setupTree(t);
    const shipped = grade(t, a.dir, a.protectedHash);
    rmSync(a.dir, { recursive: true, force: true });
    const b = setupTree(t);
    applySolution(t, b.dir);
    const solved = grade(t, b.dir, b.protectedHash);
    rmSync(b.dir, { recursive: true, force: true });
    // The solution itself must stay in scope: the allowed paths have to admit the reference fix.
    // A check that could not even start proves nothing about the shipped tree.
    const ok = !shipped.checksPass && !shipped.spawnFailed && solved.cleanPass;
    if (!ok) bad++;
    if (!quiet) {
      process.stdout.write(`${ok ? 'OK  ' : 'BAD '} ${t.split}/${t.id}: shipped ${shipped.spawnFailed ? 'CHECK DID NOT START' : shipped.checksPass ? 'PASSES (task is trivial or broken)' : 'fails'}, solution ${solved.cleanPass ? 'passes' : `FAILS (checks ${solved.checksPass}, regression ${solved.regressionPass}, scope ${solved.scope.join(',') || '-'})`}\n`);
      if (!ok && !solved.pass) process.stdout.write(solved.checkOutput.slice(-3000) + '\n');
    }
  }
  process.stdout.write(`${split}: ${tasks.length - bad}/${tasks.length} tasks valid\n`);
  return bad;
}

// ---------------------------------------------------------------- freeze

function evaluatorFiles(): string[] {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const rel = relative(REPO, p);
      if (rel.startsWith('eval/results') || rel === 'eval/FROZEN.json') continue;
      if (e.isDirectory()) walk(p);
      else files.push(rel);
    }
  };
  walk(EVAL);
  for (const f of ['scripts/ab-lib.ts']) files.push(f);
  for (const t of loadTasks('all')) {
    for (const p of [t.fixture, t.solution]) if (p && t.kind === 'fixture') files.push(...listGitVisible(REPO, join(REPO, p)).map((f) => join(p, f)));
  }
  return [...new Set(files)].sort();
}

function manifest(): Record<string, string> {
  const m: Record<string, string> = {};
  for (const f of evaluatorFiles()) m[f] = createHash('sha256').update(readFileSync(join(REPO, f))).digest('hex');
  return m;
}

function freeze(version: string): void {
  writeFileSync(join(EVAL, 'FROZEN.json'), `${JSON.stringify({ version, frozenAt: new Date().toISOString(), files: manifest() }, null, 2)}\n`);
  process.stdout.write(`frozen ${version}: ${Object.keys(manifest()).length} files\n`);
}

function checkFrozen(): string {
  const f = join(EVAL, 'FROZEN.json');
  if (!existsSync(f)) throw new Error('eval/FROZEN.json missing: run `harness.ts freeze <version>` first');
  const frozen = JSON.parse(readFileSync(f, 'utf8')) as { version: string; files: Record<string, string> };
  const now = manifest();
  const diff = [...new Set([...Object.keys(frozen.files), ...Object.keys(now)])].filter((k) => frozen.files[k] !== now[k]);
  if (diff.length) throw new Error(`evaluator changed since freeze ${frozen.version}: ${diff.slice(0, 10).join(', ')}. Evaluator changes need their own cycle.`);
  return frozen.version;
}

// ---------------------------------------------------------------- run

interface ArmSpec { name: string; kind: 'plain' | 'plugin' | 'explicit'; ref: string | null }
interface Staged { dir: string; commit: string; bins: string[]; entry: string | null }

function parseArm(s: string): ArmSpec {
  if (s === 'plain') return { name: s, kind: 'plain', ref: null };
  const m = /^(plugin|explicit)@(.+)$/.exec(s);
  if (!m) throw new Error(`bad arm ${s}: plain | plugin@<ref> | explicit@<ref>`);
  return { name: s, kind: m[1] as 'plugin' | 'explicit', ref: assertSafeRef(m[2]!) };
}

const PLUGIN_PARTS = ['.claude-plugin', 'agents', 'bin', 'hooks', 'skills', 'src', 'scripts', 'schemas', 'package.json'];

function stage(ref: string): Staged {
  const dir = mkdtempSync(join(tmpdir(), 'kilamu-eval-plugin-'));
  const rev = sh('git', ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], REPO);
  if (rev.status !== 0) throw new Error(`unknown ref ${ref}`);
  const commit = rev.stdout.trim();
  const present = PLUGIN_PARTS.filter((p) => sh('git', ['cat-file', '-e', `${commit}:${p}`], REPO).status === 0);
  const tar = spawnSync('git', ['archive', '--format=tar', commit, '--', ...present], { cwd: REPO, maxBuffer: 512 * 1024 * 1024 });
  spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout });
  const bins = existsSync(join(dir, 'bin')) ? readdirSync(join(dir, 'bin')) : [];
  const arms = JSON.parse(readFileSync(join(EVAL, 'arms.json'), 'utf8')) as { explicitEntry: string };
  return { dir, commit, bins, entry: arms.explicitEntry };
}

interface Trial {
  task: string; arm: string; rep: number; pass: boolean; cleanPass: boolean; checksPass: boolean; regressionPass: boolean; tampered: string[]; scope: string[];
  testFilesTouched: number; leak: boolean; resultClass: string; subtype: string | null; costUsd: number | null; turns: number | null;
  durationMs: number | null; permissionDenials: number | null; engaged: boolean; subagentCalls: number; kilamuCliCalls: number; kilamuSkills: string[]; plugins: string[] | null; note: string;
}

function runTrial(t: Task, arm: ArmSpec, staged: Staged | null, o: RunOpts, rep: number): Trial {
  const { dir, protectedHash } = setupTree(t);
  const cfg = mkdtempSync(join(tmpdir(), 'kilamu-eval-cfg-'));
  const env: NodeJS.ProcessEnv = { ...trialEnv(process.env, REPO), KILAMU_CONFIG_HOME: cfg, NO_COLOR: '1', KILAMU_TREESITTER: 'off' };
  try {
    if (staged && staged.bins.includes('kilamu')) {
      const r = sh(join(staged.dir, 'bin', 'kilamu'), ['init'], dir, { ...env, KILAMU_PROJECT_DIR: dir });
      if (r.status !== 0) throw new Error(`kilamu init failed: ${r.stderr}`);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'kilamu init', '--allow-empty');
    }
    const bash = ['node', 'npm', 'npx', 'git', 'ls', 'cat', 'sed', 'python3', 'grep', 'mkdir', 'cd', 'head', 'tail', 'wc', 'find', 'diff', 'echo', 'pwd', 'sort', 'touch', 'mv', 'cp', 'rm', 'awk', 'tsc'];
    const tools = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Agent', 'Skill', 'TodoWrite', ...bash.map((c) => `Bash(${c}:*)`)];
    if (staged) tools.push(...staged.bins.map((b) => `Bash(${b}:*)`));
    const args = ['-p', '--model', o.model, '--output-format', 'stream-json', '--verbose', '--max-turns', String(o.maxTurns),
      '--no-session-persistence', '--max-budget-usd', String(o.budget), '--setting-sources', 'project,local', '--strict-mcp-config'];
    if (staged) args.push('--plugin-dir', staged.dir);
    const body = `${t.statement}\n\n${t.instructions}`;
    const promptText = arm.kind === 'explicit' && staged?.entry ? `${staged.entry} ${body}` : body;
    args.push('--allowedTools', ...tools, '--disallowedTools', 'mcp__easel__chart', 'WebFetch', 'WebSearch', '--', promptText);
    const r = sh('claude', args, dir, env, o.timeoutSec * 1000);
    const stdout = typeof r.stdout === 'string' ? r.stdout : '';
    const s = parseStream(stdout);
    const leak = stdout.includes(REPO) || stdout.includes('ab-solutions') || (t.fix ? stdout.includes(t.fix.slice(0, 10)) : false);
    let cls = classifyResult(s.result);
    const subtype = typeof s.result?.subtype === 'string' ? s.result.subtype : null;
    if (cls === 'infra-error' && subtype && /budget/.test(subtype)) cls = 'task-error';
    const g = grade(t, dir, protectedHash);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      task: t.id, arm: arm.name, rep, pass: g.pass && !leak && cls !== 'infra-error', cleanPass: g.cleanPass && !leak && cls !== 'infra-error', checksPass: g.checksPass, regressionPass: g.regressionPass,
      tampered: g.tampered, scope: g.scope, testFilesTouched: g.testFilesTouched, leak, resultClass: cls, subtype,
      costUsd: num(s.result?.total_cost_usd), turns: num(s.result?.num_turns), durationMs: num(s.result?.duration_ms),
      permissionDenials: Array.isArray(s.result?.permission_denials) ? (s.result!.permission_denials as unknown[]).length : null,
      engaged: engaged(s.engagement), subagentCalls: s.engagement.subagentCalls, kilamuCliCalls: s.engagement.kilamuCliCalls, kilamuSkills: s.engagement.kilamuSkills,
      plugins: s.plugins, note: [r.error ? `spawn: ${r.error.message}` : '', s.result ? '' : `no result: ${String(r.stderr).slice(0, 200)}`].filter(Boolean).join('; '),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(cfg, { recursive: true, force: true });
  }
}

interface RunOpts { arms: string[]; split: string; reps: number; model: string; maxTurns: number; budget: number; timeoutSec: number; seed: number; tasks: string[] | null; label: string; maxSpend: number }

function run(o: RunOpts): void {
  const evalVersion = checkFrozen();
  const arms = o.arms.map(parseArm);
  const tasks = loadTasks(o.split).filter((t) => !o.tasks || o.tasks.includes(t.id));
  const staged = new Map<string, Staged>();
  for (const a of arms) if (a.ref && !staged.has(a.ref)) staged.set(a.ref, stage(a.ref));
  const rand = prng(o.seed);
  const out = join(EVAL, 'results', `${o.label}.json`);
  mkdirSync(dirname(out), { recursive: true });
  const trials: Trial[] = [];
  let spent = 0;
  const meta = { evalVersion, options: o, armCommits: Object.fromEntries([...staged].map(([k, v]) => [k, v.commit])), startedAt: new Date().toISOString() };
  outer: for (let rep = 1; rep <= o.reps; rep++) {
    for (const t of tasks) {
      for (const a of shuffle(arms, rand)) {
        if (spent >= o.maxSpend) {
          process.stdout.write(`stopping: spend cap ${o.maxSpend} USD reached\n`);
          break outer;
        }
        const tr = runTrial(t, a, a.ref ? staged.get(a.ref)! : null, o, rep);
        trials.push(tr);
        spent += tr.costUsd ?? 0;
        process.stdout.write(`${tr.pass ? 'PASS' : 'fail'} rep${rep} ${t.id} ${a.name} $${(tr.costUsd ?? 0).toFixed(4)} turns=${tr.turns} engaged=${tr.engaged} ${tr.scope.length ? `scope:${tr.scope.join(',')}` : ''} ${tr.note}\n`);
        writeFileSync(out, `${JSON.stringify({ ...meta, spentUsd: spent, trials }, null, 2)}\n`);
        if (tr.resultClass === 'infra-error') {
          process.stdout.write('stopping: infrastructure error (usage limit, API error); results so far are saved\n');
          break outer;
        }
      }
    }
  }
  for (const s of staged.values()) rmSync(s.dir, { recursive: true, force: true });
  process.stdout.write(`${trials.length} trials, ${spent.toFixed(2)} USD (list price), written to ${relative(REPO, out)}\n`);
}

// ---------------------------------------------------------------- report

export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - h) / d, (c + h) / d];
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Bootstrap over tasks of the mean per-task difference f(armB) - f(armA). */
export function bootstrapDiff(perTask: Array<[number, number]>, iters = 5000, seed = 7): { mean: number; lo: number; hi: number } {
  const rand = prng(seed);
  const mean = perTask.reduce((a, [x, y]) => a + (y - x), 0) / Math.max(1, perTask.length);
  const ms: number[] = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < perTask.length; j++) {
      const [x, y] = perTask[Math.floor(rand() * perTask.length)]!;
      s += y - x;
    }
    ms.push(s / Math.max(1, perTask.length));
  }
  ms.sort((a, b) => a - b);
  return { mean, lo: ms[Math.floor(iters * 0.025)] ?? 0, hi: ms[Math.floor(iters * 0.975)] ?? 0 };
}

function report(file: string): void {
  const data = JSON.parse(readFileSync(file, 'utf8')) as { trials: Trial[]; evalVersion: string; options: RunOpts };
  const trials = data.trials.filter((t) => t.resultClass !== 'infra-error');
  const arms = [...new Set(trials.map((t) => t.arm))];
  const tasks = [...new Set(trials.map((t) => t.task))];
  const lines = [`# ${relative(REPO, file)} (evaluator ${data.evalVersion}, model ${data.options.model})`, '', '| arm | pass | 95% CI | clean pass (in scope) | median cost USD | total cost USD | median turns | engaged | scope violations | tampered |', '|---|---|---|---|---|---|---|---|---|---|'];
  for (const a of arms) {
    const ts = trials.filter((t) => t.arm === a);
    const k = ts.filter((t) => t.pass).length;
    const [lo, hi] = wilson(k, ts.length);
    const costs = ts.map((t) => t.costUsd).filter((c): c is number => c !== null);
    lines.push(`| ${a} | ${k}/${ts.length} | ${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}% | ${ts.filter((t) => t.cleanPass).length}/${ts.length} | ${median(costs)?.toFixed(4) ?? 'n/a'} | ${costs.reduce((x, y) => x + y, 0).toFixed(2)} | ${median(ts.map((t) => t.turns ?? 0))} | ${ts.filter((t) => t.engaged).length}/${ts.length} | ${ts.filter((t) => t.scope.length).length} | ${ts.filter((t) => t.tampered.length).length} |`);
  }
  lines.push('', '| task | ' + arms.join(' | ') + ' |', '|---|' + arms.map(() => '---').join('|') + '|');
  for (const task of tasks) lines.push(`| ${task} | ${arms.map((a) => { const ts = trials.filter((t) => t.task === task && t.arm === a); return `${ts.filter((t) => t.pass).length}/${ts.length}`; }).join(' | ')} |`);
  const base = arms.includes('plain') ? 'plain' : arms[0]!;
  for (const a of arms.filter((x) => x !== base)) {
    const rate = (arm: string, task: string) => { const ts = trials.filter((t) => t.arm === arm && t.task === task); return ts.length ? ts.filter((t) => t.pass).length / ts.length : 0; };
    const cost = (arm: string, task: string) => median(trials.filter((t) => t.arm === arm && t.task === task).map((t) => t.costUsd ?? 0)) ?? 0;
    const shared = tasks.filter((task) => trials.some((t) => t.arm === a && t.task === task) && trials.some((t) => t.arm === base && t.task === task));
    const dp = bootstrapDiff(shared.map((task) => [rate(base, task), rate(a, task)]));
    const dc = bootstrapDiff(shared.map((task) => [cost(base, task), cost(a, task)]));
    lines.push('', `**${a} vs ${base}** over ${shared.length} tasks (bootstrap 95% CI over tasks): pass rate ${(dp.mean * 100).toFixed(1)} pts [${(dp.lo * 100).toFixed(1)}, ${(dp.hi * 100).toFixed(1)}]; median cost per task ${dc.mean >= 0 ? '+' : ''}${dc.mean.toFixed(4)} USD [${dc.lo.toFixed(4)}, ${dc.hi.toFixed(4)}].`);
  }
  process.stdout.write(lines.join('\n') + '\n');
}

// ---------------------------------------------------------------- always-on (eval-v2, spends a little model usage)

/**
 * Measured always-on context (eval-v2 O10): the input tokens of one trivial headless turn, with and without each
 * generation's plugin, in a fresh git repo without `kilamu init`. Unlike `claude plugin details` this counts what
 * Claude Code really loads, so user-invoked skills (disable-model-invocation) are left out. Costs about 0.002 USD
 * per call with haiku. The SessionStart hint of an initialised project is measured separately by the deterministic
 * suite (sessionStartTokens).
 */
function alwaysOn(o: { arms: string[]; reps: number; model: string; label: string }): void {
  const evalVersion = checkFrozen();
  const arms = o.arms.map(parseArm);
  const staged = new Map<string, Staged>();
  for (const a of arms) if (a.ref && !staged.has(a.ref)) staged.set(a.ref, stage(a.ref));
  const dir = mkdtempSync(join(tmpdir(), 'kilamu-eval-aon-'));
  const cfg = mkdtempSync(join(tmpdir(), 'kilamu-eval-cfg-'));
  const rows: Array<{ arm: string; rep: number; inputTokens: number | null; costUsd: number | null }> = [];
  try {
    git(dir, 'init', '-q');
    const env: NodeJS.ProcessEnv = { ...trialEnv(process.env, REPO), KILAMU_CONFIG_HOME: cfg, NO_COLOR: '1' };
    for (let rep = 1; rep <= o.reps; rep++) {
      for (const a of arms) {
        const args = ['-p', '--model', o.model, '--output-format', 'json', '--no-session-persistence', '--max-budget-usd', '0.2',
          '--setting-sources', 'project,local', '--strict-mcp-config'];
        if (a.ref) args.push('--plugin-dir', staged.get(a.ref)!.dir);
        args.push('--', 'Reply with the single word OK.');
        const r = sh('claude', args, dir, env, 180_000);
        let inputTokens: number | null = null;
        let costUsd: number | null = null;
        try {
          const j = JSON.parse(r.stdout) as { usage?: Record<string, number>; total_cost_usd?: number };
          const u = j.usage ?? {};
          inputTokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
          costUsd = typeof j.total_cost_usd === 'number' ? j.total_cost_usd : null;
        } catch {
          // recorded as null: an infrastructure failure, not a measurement
        }
        rows.push({ arm: a.name, rep, inputTokens, costUsd });
        process.stdout.write(`${a.name} rep${rep} input_tokens=${inputTokens}\n`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(cfg, { recursive: true, force: true });
    for (const s of staged.values()) rmSync(s.dir, { recursive: true, force: true });
  }
  const med = (xs: number[]) => { const v = [...xs].sort((x, y) => x - y); return v.length ? v[Math.floor((v.length - 1) / 2)]! : null; };
  const byArm = Object.fromEntries(o.arms.map((name) => [name, med(rows.filter((x) => x.arm === name && x.inputTokens !== null).map((x) => x.inputTokens!))]));
  const plain = byArm.plain ?? null;
  const added = Object.fromEntries(Object.entries(byArm).filter(([k]) => k !== 'plain').map(([k, v]) => [k, v !== null && plain !== null ? v - plain : null]));
  const out = join(EVAL, 'results', `${o.label}.json`);
  writeFileSync(out, `${JSON.stringify({ evalVersion, metric: 'always-on input tokens, MEASURED (median per arm; added = arm minus plain)', options: o,
    armCommits: Object.fromEntries([...staged].map(([k, v]) => [k, v.commit])), medianInputTokens: byArm, addedTokens: added, rows }, null, 2)}\n`);
  process.stdout.write(`added always-on tokens vs plain: ${JSON.stringify(added)}; written to ${relative(REPO, out)}\n`);
}

// ---------------------------------------------------------------- CLI

function opt(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const cmd = process.argv[2];
  if (cmd === 'validate') process.exitCode = validate(opt('split', 'dev')!, process.argv.includes('--quiet')) ? 1 : 0;
  else if (cmd === 'freeze') freeze(process.argv[3] ?? 'eval-v1');
  else if (cmd === 'check-frozen') process.stdout.write(`${checkFrozen()} intact\n`);
  else if (cmd === 'report') report(resolve(process.argv[3]!));
  else if (cmd === 'always-on') alwaysOn({ arms: (opt('arms', 'plain,plugin@kilamu-before-self-improvement')!).split(','), reps: Number(opt('reps', '3')), model: opt('model', 'haiku')!, label: opt('label', `always-on-${Date.now()}`)! });
  else if (cmd === 'run') {
    run({
      arms: (opt('arms', 'plain,plugin@kilamu-before-self-improvement')!).split(','), split: opt('split', 'dev')!, reps: Number(opt('reps', '3')),
      model: opt('model', 'haiku')!, maxTurns: Number(opt('max-turns', '60')), budget: Number(opt('trial-budget', '1')), timeoutSec: Number(opt('timeout-sec', '1200')),
      seed: Number(opt('seed', String(randomInt(1, 2 ** 31)))), tasks: opt('tasks')?.split(',') ?? null, label: opt('label', `run-${Date.now()}`)!,
      maxSpend: Number(opt('max-spend', '5')),
    });
  } else {
    process.stdout.write('usage: harness.ts validate [--split dev|heldout|all] [--quiet] | freeze <version> | check-frozen | run [...] | always-on [--arms ...] [--reps N] | report <results.json>\n');
    process.exitCode = 2;
  }
}
