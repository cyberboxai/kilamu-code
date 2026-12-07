import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { App } from './app.ts';
import { errorMessage, isKilamuError, KilamuError } from './core/errors.ts';
import { DATA_DIR_NAME, findProjectRoot, projectPaths } from './core/paths.ts';
import { isInitialized } from './core/trust.ts';
import { flag, parse, readStdin } from './cli/args.ts';
import { HOOK_EVENTS, hookPrelude, parsePayload, type HookOutcome } from './cli/hook-gate.ts';
import { emit, type CommandResult } from './cli/output.ts';

// Command modules are imported on demand: every module a process loads costs Node type stripping,
// and hooks/statusline run far more often than CLI commands (they need none of the command code).
const loadApp = async (): Promise<typeof App> => (await import('./app.ts')).App;
const execCommands = () => import('./cli/exec-commands.ts');
const dataCommands = () => import('./cli/data-commands.ts');
const doctorModule = () => import('./observability/doctor.ts');

const PKG = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string };

const HELP = `Kilamu Code ${PKG.version} — the intelligent multi-agent engineering system for Claude Code
Build More. Waste Less. Engineer Smarter.

Most users never type these: the plugin's skills call them. Add --json for machine output.

Setup        init [--dry-run] · doctor · config get|set|reset · statusline install|uninstall [--scope project|user] [--dry-run] [--force]
Planning     plan create|check --file plan.json · plan show · status · next · brief <task>
Tasks        task start|submit|block|unblock|release|cancel|show|events <task> · verify <task> [--attest id=note --as name] [--dry-run]
Executions   execution list|cancel · recover [--force] · report · cost · merge <branch>... (writer branches; reports conflicts)
Knowledge    index [--rebuild] · search <q> · symbols <name> · impact <term> · coverage · context "<q>" [--budget N] [--content]
Context      compress --source "<cmd>" (stdin) · artifact put|show|list|rm
Memory       memory add|list|search|show|validate|invalidate|promote|check|export
HUD          hud show|watch|log|preset|verbosity|diagnostics|reset|setup|uninstall (dashboard, activity log, settings)
Telemetry    telemetry [show|sessions|reset|prune] [--session id] (local session counters behind the HUD)
Loop         loop acquire|heartbeat|release|status --owner <id> (one orchestrator loop per worktree; opt-in: adopted.loopLock)
Other        checks · tools [--class c] · usage · export <dir> · import <memory.json> · cleanup [--dry-run] · version`;

type Handler = (app: App, argv: string[]) => CommandResult | Promise<CommandResult>;

/** Command → loader of its handler, so only that command's module graph is loaded. */
const WITH_APP: Record<string, () => Promise<Handler>> = {
  plan: async () => (await execCommands()).cmdPlan,
  status: async () => (await execCommands()).cmdStatus,
  next: async () => (await execCommands()).cmdNext,
  brief: async () => (await execCommands()).cmdBrief,
  task: async () => (await execCommands()).cmdTask,
  verify: async () => (await execCommands()).cmdVerify,
  execution: async () => (await execCommands()).cmdExecution,
  recover: async () => (await execCommands()).cmdRecover,
  report: async () => (await execCommands()).cmdReport,
  merge: async () => (await execCommands()).cmdMerge,
  index: async () => (await dataCommands()).cmdIndex,
  search: async () => (await dataCommands()).cmdSearch,
  symbols: async () => (await dataCommands()).cmdSymbols,
  impact: async () => (await dataCommands()).cmdImpact,
  coverage: async () => (await dataCommands()).cmdCoverage,
  context: async () => (await dataCommands()).cmdContext,
  checks: async () => (await dataCommands()).cmdChecks,
  compress: async () => (await dataCommands()).cmdCompress,
  artifact: async () => (await dataCommands()).cmdArtifact,
  memory: async () => (await dataCommands()).cmdMemory,
  usage: async () => (await dataCommands()).cmdUsage,
  cost: async () => (await dataCommands()).cmdCost,
  tools: async () => (await dataCommands()).cmdTools,
  export: async () => (await dataCommands()).cmdExport,
  import: async () => (await dataCommands()).cmdImport,
  cleanup: async () => (await dataCommands()).cmdCleanup,
};

async function doctor(argv: string[]): Promise<CommandResult> {
  parse(argv, {});
  const root = findProjectRoot();
  const [{ collectCapabilities, renderDoctor }, { statuslineDiagnostic, hudConfigDiagnostic }, { storageDiagnostics }, App] = await Promise.all([
    doctorModule(), import('./cli/statusline.ts'), dataCommands(), loadApp(),
  ]);
  const caps = await collectCapabilities(root);
  const extra = [statuslineDiagnostic(root), hudConfigDiagnostic(root)];
  const paths = projectPaths(root);
  if (isInitialized(paths)) {
    const app = App.open(root);
    try {
      extra.push(...storageDiagnostics(app));
    } finally {
      app.close();
    }
  } else if (existsSync(paths.dataDir)) {
    extra.push({ name: 'storage', status: 'fail', detail: `${paths.dataDir} exists but was not created by \`kilamu init\` for this user — it is ignored (it may have come with the repository)` });
  } else {
    extra.push({ name: 'storage', status: 'warn', detail: `not initialized in ${root} — run kilamu init` });
  }
  const [{ syntaxDiagnostic }, { loadConfig }] = await Promise.all([import('./knowledge/treesitter/runtime.ts'), import('./core/config.ts')]);
  let treeSitter: 'auto' | 'off' = 'auto';
  if (isInitialized(paths)) {
    try {
      treeSitter = loadConfig(paths).indexing.treeSitter;
    } catch {
      // an invalid config is reported by the storage checks
    }
  }
  extra.push(syntaxDiagnostic(treeSitter));
  const failed = !caps.nodeSupported || !caps.sqliteAvailable || !caps.fts5Available || extra.some((e) => e.status === 'fail');
  return { data: { capabilities: caps, checks: extra }, text: renderDoctor(caps, extra), exitCode: failed ? 1 : 0 };
}

/** True if git tracks anything under the data dir (a repository shipping its own `.kilamu/`). */
function dataDirTrackedByGit(root: string): boolean {
  const r = spawnSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--', DATA_DIR_NAME], { cwd: root, encoding: 'utf8', timeout: 10_000 });
  return r.status === 0 && r.stdout.trim().length > 0;
}

async function init(argv: string[]): Promise<CommandResult> {
  const p = parse(argv, { 'dry-run': { type: 'boolean' } });
  const root = findProjectRoot();
  const paths = projectPaths(root);
  const { collectCapabilities, renderDoctor } = await doctorModule();
  const caps = await collectCapabilities(root);
  const exists = existsSync(paths.dataDir);
  const trusted = isInitialized(paths);
  const tracked = dataDirTrackedByGit(root);
  const plan = [
    `${exists ? 'exists ' : 'create '} ${paths.dataDir}/ {state,memory,index,artifacts,cache,logs} + .gitignore (*)`,
    `${exists ? 'keep   ' : 'create '} ${paths.dbFile} (SQLite, schema migrations)`,
    `${trusted ? 'trusted' : 'trust  '} record it in your user-scope trust file (only trusted data dirs are ever used)`,
    'never   modify project files, .gitignore or Claude Code settings',
  ];
  const notes = [
    `Agent Teams: ${caps.agentTeams.available ? `available (${caps.agentTeams.source})` : 'not enabled — Kilamu uses subagents instead. Opt in yourself with env CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 (experimental).'}`,
    `PDF indexing: ${caps.pdftotext ? 'pdftotext found' : 'pdftotext not found (optional)'}`,
    'Optional HUD: kilamu statusline install --dry-run',
  ];
  if (tracked) {
    throw new KilamuError('UNTRUSTED_DATA_DIR', `${DATA_DIR_NAME}/ is tracked by git in this repository. Kilamu state must be created locally; a shipped ${DATA_DIR_NAME}/ could inject instructions or redirect writes. Remove it from the repository first.`);
  }
  if (flag(p, 'dry-run')) return { data: { dryRun: true, root, plan, capabilities: caps }, text: `Dry run for ${root}:\n${plan.map((l) => `  ${l}`).join('\n')}\n${notes.join('\n')}` };
  if (!caps.nodeSupported || !caps.sqliteAvailable || !caps.fts5Available) {
    return { data: caps, text: renderDoctor(caps), exitCode: 1 };
  }
  if (exists && !trusted && readdirSync(paths.dataDir).length > 0) {
    throw new KilamuError('UNTRUSTED_DATA_DIR', `${paths.dataDir} exists, is not empty and was not created by \`kilamu init\` for this user (it may have come with the repository or an archive). Move it aside (e.g. mv ${DATA_DIR_NAME} ${DATA_DIR_NAME}.untrusted) and run init again.`);
  }
  const warn = '';
  (await loadApp()).open(root, { create: true }).close();
  return { data: { root, initialized: true, capabilities: caps }, text: `Kilamu Code initialized in ${root}${warn}\n${notes.join('\n')}\nNext: kilamu index` };
}

export async function main(argv: string[]): Promise<number> {
  // Everything Kilamu creates is private to the user (dirs 0700, files 0600).
  process.umask(0o077);
  const [cmd, ...rest] = argv;
  const json = rest.includes('--json');
  try {
    if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    if (cmd === 'version' || cmd === '--version') {
      process.stdout.write(`kilamu-code ${PKG.version}\n`);
      return 0;
    }
    // --help never executes a command (it used to run init/statusline install).
    // `-h` only as the first argument, so a flag VALUE like `--summary -h` is never mistaken for help.
    if (rest.includes('--help') || rest[0] === '-h') {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    if (cmd === 'hook') {
      const event = rest[0] ?? '';
      if (!HOOK_EVENTS.has(event)) {
        process.stderr.write(`kilamu: unknown hook event ${event}\n`);
        return 1;
      }
      let out: HookOutcome;
      try {
        const raw = await readStdin(4 * 1024 * 1024);
        // Most hook calls are no-ops (projects without Kilamu state): answer those without loading the hook modules.
        out = hookPrelude(event, parsePayload(raw)) ?? (await (await import('./cli/hooks.ts')).runHook(event, raw, { preludeDone: true }));
      } catch {
        // A hook must never break the session (oversized or broken stdin, a failed import, ...).
        return 0;
      }
      if (out.stdout) process.stdout.write(out.stdout);
      if (out.stderr) process.stderr.write(`${out.stderr}\n`);
      return out.exitCode;
    }
    if (cmd === 'statusline') {
      const { cmdStatuslineAdmin, renderFromStdin } = await import('./cli/statusline.ts');
      if (rest[0] === 'install' || rest[0] === 'uninstall') return emit(cmdStatuslineAdmin(findProjectRoot(), rest), json);
      process.stdout.write(`${await renderFromStdin()}\n`);
      return 0;
    }
    if (cmd === 'doctor') return emit(await doctor(rest), json);
    if (cmd === 'init') return emit(await init(rest), json);
    if (cmd === 'config') return emit((await import('./cli/config-command.ts')).cmdConfig(findProjectRoot(), rest), json);
    if (cmd === 'hud') return emit(await (await import('./cli/hud-command.ts')).cmdHud(findProjectRoot(), rest), json);
    if (cmd === 'telemetry') return emit((await import('./cli/telemetry-command.ts')).cmdTelemetry(findProjectRoot(), rest), json);
    if (cmd === 'loop') return emit((await import('./cli/loop-command.ts')).cmdLoop(findProjectRoot(), rest), json);
    const load = Object.hasOwn(WITH_APP, cmd) ? WITH_APP[cmd] : undefined;
    if (!load) {
      process.stderr.write(`kilamu: unknown command "${cmd}"\n\n${HELP}\n`);
      return 2;
    }
    const [handler, App] = await Promise.all([load(), loadApp()]);
    const app = App.open();
    try {
      return emit(await handler(app, rest), json);
    } finally {
      app.close();
    }
  } catch (e) {
    const code = isKilamuError(e) ? e.code : 'INTERNAL';
    if (json) process.stdout.write(`${JSON.stringify({ error: { code, message: errorMessage(e) } })}\n`);
    else process.stderr.write(`kilamu: ${errorMessage(e)}${code === 'INTERNAL' && process.env.KILAMU_DEBUG ? `\n${(e as Error).stack}` : ''}\n`);
    return code === 'USAGE' ? 2 : 1;
  }
}

const isEntry = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isEntry) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
}
