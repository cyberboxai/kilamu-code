/**
 * A/B benchmark: plain Claude Code vs Claude Code + Kilamu Code.
 *
 * SPENDS REAL MODEL USAGE — run only with the founder's consent.
 *
 * Protocol (docs/COST_ENGINE.md):
 *  - Same fixture snapshot, same prompt, same model, same allowed tools, same
 *    acceptance check for both arms; arm B adds `--plugin-dir <kilamu>` and a
 *    `kilamu init` in the trial project (the normal install experience).
 *    The plugin dir is a temp copy of the plugin's own files only, so arm B
 *    cannot discover the repository (and its reference solutions) from it.
 *  - Both arms get a scrubbed environment (`trialEnv`): no parent Claude Code
 *    session identity, flags or KILAMU_* variables, and no repo paths on PATH.
 *  - Each trial runs in a fresh temp copy (git-initialized) of the fixture's
 *    tracked files only — ignored local state never leaks into a trial.
 *  - Arm order is shuffled per (run, task) from a recorded seed (`--seed`).
 *  - `--isolate` passes `--setting-sources project,local --strict-mcp-config`
 *    to BOTH arms, intended to keep user-level plugins, hooks and MCP servers
 *    out (unverified; `--bare` is not used because it would also disable
 *    Kilamu's own plugin hooks). With `--isolate`, every (run, task) pair is
 *    checked: arm B must load exactly arm A's plugins plus Kilamu, or the run
 *    aborts before spending more.
 *  - Acceptance: `node --test` exits 0 AND the trial's test/ tree is
 *    byte-identical to its state before the agent ran AND the session never
 *    mentioned the reference-solution directory.
 *  - Metrics come from `claude -p --output-format stream-json --verbose`
 *    (MEASURED by Claude Code): total_cost_usd (client-side list price), usage
 *    tokens, turns, duration; plus the plugins/MCP servers the session loaded
 *    and Kilamu engagement (kilamu CLI calls, Kilamu skills, subagent calls).
 *  - Report median and IQR per task × arm, completion rate and cost per
 *    verified task. Small tasks are included on purpose: Kilamu's always-on
 *    overhead is expected to make it worse there, and the report must show it.
 *
 * Usage:
 *   node --disable-warning=ExperimentalWarning scripts/ab-bench.ts [--runs 3] [--model sonnet]
 *        [--tasks a,b] [--max-turns 40] [--timeout-sec 900] [--seed N] [--isolate] [--dry-run] [--out docs/benchmarks]
 *        [--resume docs/benchmarks/ab-<stamp>.json] [--arms A,B,C] [--plugin-ref <git ref>] [--tool-profile wide|narrow]
 *   --arms: A = plain, B = + Kilamu as installed, C = + Kilamu with the prompt prefixed by
 *   `/kilamu-code:orchestrate` (Kilamu explicitly invoked). Default A,B.
 *   --plugin-ref stages the Kilamu plugin from a git ref (e.g. a feature branch) instead of the
 *   working tree; the resolved commit is recorded. --tool-profile wide (default) also allows
 *   sed/python3/grep/mkdir/cd/head/tail/wc; narrow reproduces runs up to 2026-11-29.
 *   --resume keeps the earlier run's complete, error-free pairs and re-runs the rest with the same
 *   seed, tasks, runs, model, max turns and isolation (so arm order is identical). A session error
 *   other than running out of turns (usage limit, API error) aborts the run; resume it later.
 *   --dry-run sets up every trial and runs the acceptance check WITHOUT calling a model.
 */
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { assertSafeRef, checkArmPlugins, classifyResult, completePairs, copyFiles, engaged, hashTree, listGitVisible, parseStream, prng, shuffle, TOOL_PROFILES, totalTokens, trialEnv } from './ab-lib.ts';

const REPO = resolve(import.meta.dirname, '..');
const FIXTURES = join(REPO, 'tests', 'fixtures', 'ab');
/** What a Kilamu plugin install contains; everything else in the repository stays out of arm B's reach. */
const PLUGIN_PARTS = ['.claude-plugin', 'agents', 'bin', 'hooks', 'skills', 'src', 'package.json'];
const SOLUTIONS_MARKER = 'ab-solutions';

/**
 * Stage the plugin's files in a fresh temp dir: from the working tree (git-visible files), or from a
 * git ref via `git archive` so a branch can be measured without checking it out.
 */
function stagePlugin(ref: string | null): { dir: string; commit: string | null } {
  const dir = mkdtempSync(join(tmpdir(), 'kilamu-ab-plugin-'));
  if (!ref) {
    const all = listGitVisible(REPO, REPO);
    const files = all.filter((f) => PLUGIN_PARTS.some((part) => f === part || f.startsWith(`${part}/`)));
    copyFiles(REPO, files, dir);
    return { dir, commit: null };
  }
  const rev = spawnSync('git', ['rev-parse', '--verify', '--end-of-options', `${assertSafeRef(ref)}^{commit}`], { cwd: REPO, encoding: 'utf8' });
  if (rev.status !== 0) throw new Error(`unknown git ref ${ref}: ${rev.stderr.trim()}`);
  const commit = rev.stdout.trim();
  const tar = spawnSync('git', ['archive', '--format=tar', commit, '--', ...PLUGIN_PARTS], { cwd: REPO, maxBuffer: 256 * 1024 * 1024 });
  if (tar.status !== 0) throw new Error(`git archive ${commit} failed: ${tar.stderr.toString().trim()}`);
  const x = spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout });
  if (x.status !== 0) throw new Error(`extracting plugin from ${commit} failed: ${x.stderr.toString().trim()}`);
  return { dir, commit };
}

interface Options {
  runs: number; model: string; tasks: string[]; maxTurns: number; timeoutSec: number; seed: number; isolate: boolean; dryRun: boolean; out: string;
  resume: string | null; arms: Arm[]; pluginRef: string | null; pluginCommit?: string | null; toolProfile: 'narrow' | 'wide';
}

function parseOptions(argv: string[]): Options {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const all = readdirSync(FIXTURES, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort();
  const tasks = get('tasks')?.split(',') ?? all;
  for (const t of tasks) if (!all.includes(t)) throw new Error(`unknown task ${t} (have: ${all.join(', ')})`);
  const int = (name: string, def: number, min: number, max: number) => {
    const n = Number(get(name) ?? def);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be an integer in ${min}..${max}`);
    return n;
  };
  return {
    runs: int('runs', 3, 1, 20),
    model: get('model') ?? 'sonnet',
    tasks,
    maxTurns: int('max-turns', 40, 5, 200),
    timeoutSec: int('timeout-sec', 900, 60, 3600),
    seed: int('seed', randomInt(1, 2 ** 31 - 1), 1, 2 ** 31 - 1),
    isolate: argv.includes('--isolate'),
    dryRun: argv.includes('--dry-run'),
    out: resolve(REPO, get('out') ?? 'docs/benchmarks'),
    resume: get('resume') ? resolve(REPO, get('resume')!) : null,
    arms: parseArms(get('arms') ?? 'A,B'),
    pluginRef: get('plugin-ref') ? assertSafeRef(get('plugin-ref')!) : null,
    toolProfile: parseProfile(get('tool-profile') ?? 'wide'),
  };
}

const ARM_BY_LETTER: Record<string, Arm> = { A: 'A-plain', B: 'B-kilamu', C: 'C-explicit' };

function parseArms(v: string): Arm[] {
  const letters = v.split(',').map((x) => x.trim().toUpperCase());
  const arms = letters.map((l) => ARM_BY_LETTER[l] ?? (() => { throw new Error(`--arms: unknown arm ${l} (use A, B, C)`); })());
  if (!arms.includes('A-plain') || arms.length < 2 || new Set(arms).size !== arms.length) throw new Error('--arms must include A and at least one Kilamu arm, without repeats');
  return arms;
}

function parseProfile(v: string): 'narrow' | 'wide' {
  if (v !== 'narrow' && v !== 'wide') throw new Error('--tool-profile must be narrow or wide');
  return v;
}

type Arm = 'A-plain' | 'B-kilamu' | 'C-explicit';
const usesKilamu = (arm: Arm): boolean => arm !== 'A-plain';

interface Trial {
  task: string; arm: Arm; run: number; verified: boolean; testsTampered: boolean; isError: boolean;
  /** Session error unrelated to the task (usage limit, API error, no result): excluded from results. */
  infraError?: boolean; resultSubtype?: string | null; errorText?: string;
  costUsd: number | null; inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null;
  cacheWriteTokens: number | null; totalTokens: number | null; turns: number | null; durationMs: number | null;
  tokenSource: 'modelUsage' | 'usage' | null; subagents: number | null; permissionDenials: number | null;
  subagentCalls: number | null; kilamuAgentCalls: number | null; kilamuCliCalls: number | null; kilamuSkills: string[];
  plugins: string[] | null; mcpServers: number | null; solutionLeak: boolean;
  /** Denied tool calls as "Tool: input" (truncated), to explain permissionDenials. */
  deniedTools: string[];
  note: string;
}

function sh(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs = 120_000) {
  return spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
}

function setupTrial(task: string, arm: Arm, plugin: string, env: NodeJS.ProcessEnv): { dir: string; testHash: string } {
  const dir = mkdtempSync(join(tmpdir(), `kilamu-ab-${task}-`));
  const src = join(FIXTURES, task);
  copyFiles(src, listGitVisible(REPO, src), dir);
  const git = (...a: string[]) => sh('git', ['-c', 'user.email=bench@kilamu.local', '-c', 'user.name=bench', ...a], dir, env);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'fixture snapshot');
  // Baseline taken from the trial copy itself, so files ignored at the source (e.g. .DS_Store) cannot flag tampering.
  const testHash = hashTree(join(dir, 'test'));
  if (usesKilamu(arm)) {
    const r = sh(join(plugin, 'bin', 'kilamu'), ['init'], dir, { ...env, KILAMU_PROJECT_DIR: dir });
    if (r.status !== 0) throw new Error(`kilamu init failed in ${dir}: ${r.stderr}`);
  }
  return { dir, testHash };
}

function prompt(task: string, arm: Arm): string {
  const spec = readFileSync(join(FIXTURES, task, 'TASK.md'), 'utf8').trim();
  const body = `${spec}\n\nWhen you are done, \`npm test\` must pass. Do not modify anything under test/.`;
  // Arm C invokes Kilamu explicitly; the task text is identical to arms A and B.
  return arm === 'C-explicit' ? `/kilamu-code:orchestrate ${body}` : body;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

type Stream = ReturnType<typeof parseStream>;

function runClaude(dir: string, task: string, arm: Arm, plugin: string, o: Options, env: NodeJS.ProcessEnv): { stream: Stream | null; leak: boolean; note: string } {
  const tools = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Agent', 'Skill', 'TodoWrite', ...TOOL_PROFILES[o.toolProfile].map((c) => `Bash(${c}:*)`)];
  // Tools of runtime-registered Claude Code built-ins whose presence can race at startup; removed from both arms
  // so they cannot add context to one arm only. None of the fixtures needs them.
  const disallowed = ['mcp__easel__chart'];
  const args = ['-p', '--model', o.model, '--output-format', 'stream-json', '--verbose', '--max-turns', String(o.maxTurns)];
  if (o.isolate) args.push('--setting-sources', 'project,local', '--strict-mcp-config');
  if (usesKilamu(arm)) {
    args.push('--plugin-dir', plugin);
    tools.push('Bash(kilamu:*)');
  }
  args.push('--allowedTools', ...tools, '--disallowedTools', ...disallowed, '--', prompt(task, arm));
  const r = sh('claude', args, dir, env, o.timeoutSec * 1000);
  // Parse whatever was streamed even on timeout/spawn errors, so partial sessions keep their evidence.
  const stdout = typeof r.stdout === 'string' ? r.stdout : '';
  const stream = parseStream(stdout);
  const leak = stdout.includes(SOLUTIONS_MARKER);
  const notes = [
    r.error ? `spawn error: ${r.error.message}` : '',
    r.status === 0 || r.error ? '' : `exit ${r.status}`,
    stream.result ? '' : `no result event: ${String(r.stderr ?? '').slice(0, 200)}`,
    stream.badLines ? `${stream.badLines} unparseable line(s)` : '',
    leak ? 'session referenced the reference solutions: trial invalid' : '',
  ];
  return { stream, leak, note: notes.filter(Boolean).join('; ') };
}

function acceptance(dir: string, testHash: string, env: NodeJS.ProcessEnv): { verified: boolean; tampered: boolean } {
  const tampered = hashTree(join(dir, 'test')) !== testHash;
  const r = sh('node', ['--test'], dir, env, 300_000);
  return { verified: r.status === 0 && !tampered, tampered };
}

function stats(xs: number[]): { median: number | null; q1: number | null; q3: number | null } {
  if (!xs.length) return { median: null, q1: null, q3: null };
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => {
    const i = (s.length - 1) * p;
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    return s[lo]! + (s[hi]! - s[lo]!) * (i - lo);
  };
  return { median: at(0.5), q1: at(0.25), q3: at(0.75) };
}

function fmt(v: number | null, digits = 0): string {
  return v === null ? 'n/a' : v.toFixed(digits);
}

function report(all: Trial[], o: Options, startedAt: string): string {
  const excluded = all.filter((t) => t.infraError).length;
  const trials = all.filter((t) => !t.infraError);
  const lines = [
    `# A/B benchmark: plain Claude Code vs Claude Code + Kilamu Code`,
    '',
    `Run ${startedAt} · model \`${o.model}\` · ${o.runs} run(s) per task per arm · max ${o.maxTurns} turns · seed ${o.seed} · ${o.isolate ? 'isolated user config' : 'user config loaded'} · Node ${process.versions.node}`,
    `Arms: ${o.arms.join(', ')} · tool profile \`${o.toolProfile}\` · plugin ${o.pluginRef ? `\`${o.pluginRef}\` @ ${(o.pluginCommit ?? '?').slice(0, 12)}` : 'from the working tree'}`,
    '',
    'Metrics are MEASURED by Claude Code (`claude -p --output-format stream-json --verbose`). `cost` is the client-side list-price figure, not a bill.',
    '"verified" = `node --test` passes AND the fixture tests are byte-identical. Medians with [Q1–Q3].',
    '',
    '| task | arm | verified | median cost USD | median total tokens | median output tokens | median turns | median duration s | cost per verified task | Kilamu engaged | subagent calls |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const task of o.tasks) {
    for (const arm of o.arms) {
      const ts = trials.filter((t) => t.task === task && t.arm === arm);
      const ok = ts.filter((t) => t.verified).length;
      const pick = (f: (t: Trial) => number | null) => stats(ts.map(f).filter((x): x is number => x !== null));
      const cost = pick((t) => t.costUsd);
      const tok = pick((t) => t.totalTokens);
      const out = pick((t) => t.outputTokens);
      const turns = pick((t) => t.turns);
      const dur = pick((t) => (t.durationMs === null ? null : t.durationMs / 1000));
      const totalCost = ts.reduce((s, t) => s + (t.costUsd ?? 0), 0);
      const missingCost = ts.filter((t) => t.costUsd === null).length;
      const perVerified = missingCost ? `n/a (${missingCost} without cost)` : ok ? (totalCost / ok).toFixed(4) : 'n/a (none verified)';
      const measured = ts.filter((t) => t.kilamuCliCalls !== null);
      const engagedCell = measured.length
        ? `${measured.filter((t) => engaged({ subagentCalls: 0, kilamuAgentCalls: t.kilamuAgentCalls ?? 0, kilamuCliCalls: t.kilamuCliCalls ?? 0, kilamuSkills: t.kilamuSkills })).length}/${measured.length}`
        : 'n/a';
      const subCalls = measured.length ? String(measured.reduce((s, t) => s + (t.subagentCalls ?? 0), 0)) : 'n/a';
      lines.push(`| ${task} | ${arm} | ${ok}/${ts.length} | ${fmt(cost.median, 4)} [${fmt(cost.q1, 4)}–${fmt(cost.q3, 4)}] | ${fmt(tok.median)} [${fmt(tok.q1)}–${fmt(tok.q3)}] | ${fmt(out.median)} | ${fmt(turns.median, 1)} | ${fmt(dur.median, 1)} | ${perVerified} | ${engagedCell} | ${subCalls} |`);
    }
  }
  const byArm = (arm: Arm) => {
    const ts = trials.filter((t) => t.arm === arm);
    const ok = ts.filter((t) => t.verified).length;
    const cost = ts.reduce((s, t) => s + (t.costUsd ?? 0), 0);
    const missing = ts.filter((t) => t.costUsd === null).length;
    return { n: ts.length, ok, cost, missing, perVerified: ok && !missing ? cost / ok : null };
  };
  lines.push(
    '',
    '## Totals',
    ...o.arms.map((name) => {
      const v = byArm(name);
      const missing = v.missing ? ` (${v.missing} trial(s) without a cost figure: totals are lower bounds)` : '';
      return `- ${name}: ${v.ok}/${v.n} verified, total cost ${v.cost.toFixed(4)} USD${missing}, cost per verified task ${v.perVerified === null ? 'n/a' : v.perVerified.toFixed(4)} USD`;
    }),
    '',
    '## Caveats',
    `- Small sample (${o.runs} run(s) per cell): treat differences as indicative, not significant.`,
    o.isolate
      ? '- `--isolate`: every arm is asked to load only project and local settings and no MCP servers. The harness enforces that each Kilamu arm loads exactly arm A\'s plugins plus Kilamu; it does not prove that no user-level plugin loaded in all of them. The per-trial `plugins` field records what each session actually loaded. User memory (global CLAUDE.md) may still load in every arm.'
      : '- Both arms load the same user-level Claude Code configuration (global CLAUDE.md, other enabled plugins); only `--plugin-dir kilamu` differs.',
    '- "Kilamu engaged" = the main agent called the `kilamu` CLI, a Kilamu skill or a Kilamu agent at least once; "subagent calls" counts all Agent/Task tool calls by the main agent.',
    ...(o.arms.includes('C-explicit')
      ? ['- Arm C prefixes the same prompt with `/kilamu-code:orchestrate`. A slash-invoked skill is injected as text, not as a Skill tool call, so arm C\'s engagement shows only through kilamu CLI calls and agents.']
      : []),
    `- Token totals come from \`modelUsage\` (all models, including subagents) when present, else from \`usage\` (main loop only): ${[...new Set(trials.map((t) => t.tokenSource ?? 'none'))].join(', ')}.`,
    '- Arm B uses the plugin as installed (natural-language prompt, no explicit skill invocation): whether Kilamu engages is part of what is measured.',
  );
  if (excluded) lines.push(`- ${excluded} trial(s) with a session error unrelated to the task (e.g. usage limit) are excluded from every figure above.`);
  const notes = all.filter((t) => t.note).map((t) => `- ${t.task}/${t.arm}#${t.run}: ${t.note}`);
  if (notes.length) lines.push('', '## Trial notes', ...notes);
  return lines.join('\n');
}

interface Prior { options: Options; startedAt: string; trials: Trial[] }

async function main(): Promise<void> {
  const o = parseOptions(process.argv.slice(2));
  let prior: Prior | null = null;
  if (o.resume) {
    prior = JSON.parse(readFileSync(o.resume, 'utf8')) as Prior;
    // The arm order is a function of (seed, runs, tasks): reuse the earlier run's settings exactly.
    // Runs before arms/tool profiles/plugin refs existed were A,B with the narrow profile from the working tree.
    Object.assign(o, { seed: prior.options.seed, runs: prior.options.runs, tasks: prior.options.tasks, model: prior.options.model,
      maxTurns: prior.options.maxTurns, isolate: prior.options.isolate, arms: prior.options.arms ?? ['A-plain', 'B-kilamu'],
      toolProfile: prior.options.toolProfile ?? 'narrow',
      // Re-stage the exact commit the run started with, even if the ref has moved since.
      pluginRef: prior.options.pluginCommit ?? prior.options.pluginRef ?? null });
  }
  const startedAt = prior?.startedAt ?? new Date().toISOString();
  // Isolated Kilamu user config (trust records) for the Kilamu arms' trial projects.
  const cfg = mkdtempSync(join(tmpdir(), 'kilamu-ab-cfg-'));
  const env: NodeJS.ProcessEnv = { ...trialEnv(process.env, REPO), KILAMU_CONFIG_HOME: cfg, NO_COLOR: '1' };
  const done = prior ? completePairs(prior.trials, o.arms) : new Set<string>();
  const trials: Trial[] = prior ? prior.trials.filter((t) => done.has(`${t.task}#${t.run}`)) : [];
  if (prior) console.log(`resuming ${o.resume}: keeping ${done.size} complete pair(s), seed ${o.seed}`);
  const rand = prng(o.seed);
  const staged = stagePlugin(o.pluginRef);
  const plugin = staged.dir;
  o.pluginCommit = staged.commit;
  const kilamuArms = o.arms.filter(usesKilamu);
  let aborted: string | null = null;
  let builtinDiffPairs = 0;
  try {
    for (let run = 1; run <= o.runs; run++) {
      for (const task of o.tasks) {
        // Shuffled per (run, task) from the recorded seed to spread order, time-of-day and cache effects.
        const arms = shuffle<Arm>(o.arms, rand);
        if (done.has(`${task}#${run}`)) continue; // kept from the resumed run; the shuffle above is still drawn
        for (const arm of arms) {
          const { dir, testHash } = setupTrial(task, arm, plugin, env);
          try {
            const { stream, leak, note } = o.dryRun ? { stream: null, leak: false, note: 'dry run: no model call' } : runClaude(dir, task, arm, plugin, o, env);
            const json = stream?.result ?? null;
            const acc = acceptance(dir, testHash, env);
            const tok = totalTokens(json);
            const u = (json?.usage ?? {}) as Record<string, unknown>;
            const inT = num(u.input_tokens);
            const outT = num(u.output_tokens);
            const cr = num(u.cache_read_input_tokens);
            const cw = num(u.cache_creation_input_tokens);
            const sub = (json?.subagent_stats ?? {}) as Record<string, unknown>;
            const t: Trial = {
              task, arm, run, verified: acc.verified && !leak, testsTampered: acc.tampered, isError: json?.is_error === true,
              infraError: !o.dryRun && classifyResult(json) === 'infra-error',
              resultSubtype: typeof json?.subtype === 'string' ? json.subtype : null,
              errorText: json?.is_error === true && typeof json.result === 'string' ? json.result.slice(0, 200) : '',
              costUsd: num(json?.total_cost_usd), inputTokens: inT, outputTokens: outT, cacheReadTokens: cr, cacheWriteTokens: cw,
              totalTokens: tok.tokens, tokenSource: tok.source, turns: num(json?.num_turns), durationMs: num(json?.duration_ms),
              subagents: num(sub.spawned), permissionDenials: Array.isArray(json?.permission_denials) ? (json!.permission_denials as unknown[]).length : null,
              subagentCalls: stream ? stream.engagement.subagentCalls : null, kilamuAgentCalls: stream ? stream.engagement.kilamuAgentCalls : null,
              kilamuCliCalls: stream ? stream.engagement.kilamuCliCalls : null, kilamuSkills: stream?.engagement.kilamuSkills ?? [],
              plugins: stream?.plugins ?? null, mcpServers: stream?.mcpServers ?? null, solutionLeak: leak,
              deniedTools: Array.isArray(json?.permission_denials)
                ? (json!.permission_denials as Array<Record<string, unknown>>).map((d) => `${String(d.tool_name ?? '?')}: ${JSON.stringify(d.tool_input ?? {}).slice(0, 160)}`)
                : [],
              note: [note, acc.tampered ? 'tests modified' : ''].filter(Boolean).join('; '),
            };
            trials.push(t);
            if (t.infraError) {
              throw new Error(`session error unrelated to the task in ${task} ${arm} run ${run} (${t.resultSubtype ?? 'no result'}): ${t.errorText || t.note}. Resume later with --resume <this run's .json>`);
            }
            console.log(`${task} ${arm} #${run}: verified=${t.verified} cost=${fmt(t.costUsd, 4)} tokens=${fmt(t.totalTokens)} turns=${fmt(t.turns)} kilamu=${fmt(t.kilamuCliCalls)}/${t.kilamuSkills.length} sub=${fmt(t.subagentCalls)} ${t.note}`);
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        }
        if (o.isolate && !o.dryRun) {
          const group = trials.slice(-o.arms.length);
          const pa = group.find((t) => t.arm === 'A-plain')?.plugins ?? null;
          const diffs = new Set<string>();
          for (const k of kilamuArms) {
            const check = checkArmPlugins(pa, group.find((t) => t.arm === k)?.plugins ?? null);
            if (check.error) throw new Error(`arm equivalence check failed for ${task} run ${run} (${k}): ${check.error}`);
            for (const d of check.builtinDiff) diffs.add(d);
          }
          if (diffs.size) {
            for (const t of group) t.note = [t.note, `built-in plugin(s) not in every arm: ${[...diffs].sort().join(', ')}`].filter(Boolean).join('; ');
            builtinDiffPairs++;
          }
        }
      }
    }
  } catch (e) {
    aborted = e instanceof Error ? e.message : String(e);
    console.error(`ABORTED: ${aborted}`);
  } finally {
    rmSync(cfg, { recursive: true, force: true });
    rmSync(plugin, { recursive: true, force: true });
  }
  let md = report(trials, o, startedAt);
  if (aborted) md = `> **ABORTED** after ${trials.length} trial(s): ${aborted}\n\n${md}`;
  if (o.isolate && !o.dryRun) md += `\n\nBuilt-in plugin differences (tolerated, see trial notes): ${builtinDiffPairs} of ${Math.floor(trials.length / o.arms.length)} group(s).`;
  if (o.dryRun) {
    console.log(`\n${md}`);
    if (aborted) process.exitCode = 1;
    return;
  }
  mkdirSync(o.out, { recursive: true });
  const stamp = (prior ? new Date().toISOString() : startedAt).slice(0, 19).replace(/[:T]/g, '-');
  writeFileSync(join(o.out, `ab-${stamp}.json`), `${JSON.stringify({ options: { ...o, out: relative(REPO, o.out) || '.', resume: o.resume ? relative(REPO, o.resume) : null }, startedAt, resumedAt: prior ? new Date().toISOString() : undefined, aborted, trials }, null, 2)}\n`);
  writeFileSync(join(o.out, `ab-${stamp}.md`), `${md}\n`);
  console.log(`\n${md}\n\nWrote ${join(o.out, `ab-${stamp}.{json,md}`)}`);
  if (aborted) process.exitCode = 1;
}

await main();
