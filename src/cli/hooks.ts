import { appendFileSync } from 'node:fs';
import { CoreApp } from '../core-app.ts';
import { Logger } from '../core/log.ts';
import { projectPaths } from '../core/paths.ts';
import { fenceUntrusted } from '../core/redact.ts';
import { compactionInstructions, orientation, reconcileExecution, type ReconcileReport } from '../execution/recovery.ts';
import { resolveHudConfig, resolveTerminalConfig } from '../core/config.ts';
import { kilamuVersion } from '../observability/hud/model.ts';
import { activeHookIds, observeHook } from '../observability/session-telemetry/observe.ts';
import { sessionBanner } from '../observability/terminal-logger/session-banner.ts';
import { readStdin } from './args.ts';
import { hookPrelude, parsePayload, projectRoot, type HookOutcome, type Payload } from './hook-gate.ts';

/**
 * Claude Code hook handlers. Contract:
 *  - Fast and local: never call a model, never index.
 *  - No-op (exit 0, no output) unless the project's data dir was created by
 *    `kilamu init` for this user (trusted) — never act on a `.kilamu/` that
 *    arrived with a cloned repository, never create state uninvited.
 *  - Internal failures exit 0 (logged) so Kilamu can never break a session;
 *    only the TaskCompleted verification gate uses exit 2 deliberately.
 */
export type { HookOutcome } from './hook-gate.ts';

function s(v: unknown): string | null {
  return typeof v === 'string' && v.length ? v : null;
}

/** `[kilamu:<exec>/<task>]` (preferred) or legacy `[kilamu:<task>]`. */
export const TASK_SUBJECT_TAG = /\[kilamu:(?:(ex_[a-z0-9]+)\/)?([A-Za-z0-9][A-Za-z0-9_.-]{0,63})\]/;

/**
 * Export the session id to this session's Bash commands (documented
 * CLAUDE_ENV_FILE mechanism for SessionStart hooks) so `kilamu task start`
 * attributes tasks to the right session even when several sessions share a project.
 */
function exportSessionEnv(sid: string): void {
  const envFile = process.env.CLAUDE_ENV_FILE;
  if (!envFile || !/^[A-Za-z0-9_-]{1,128}$/.test(sid)) return;
  try {
    appendFileSync(envFile, `export KILAMU_SESSION_ID=${sid}\n`, { mode: 0o600 });
  } catch {
    // best effort: without it, tasks stay unattributed (safe, just less automatic recovery)
  }
}

/**
 * Injected at session start when no execution is ACTIVE (config `hints.sessionStart`).
 * In the 70-trial A/B benchmark the model never invoked a Kilamu skill on its own (0/35),
 * so the always-on layer was pure overhead; this names the skills and when NOT to use them.
 */
export const ENGAGEMENT_HINT =
  '[Kilamu Code] Kilamu is set up in this project. Before starting work with two or more distinct deliverables, ' +
  'cross-module changes or a migration, invoke the `kilamu-code:orchestrate` skill: it plans tasks, picks single/subagent/team ' +
  'execution and only reports work done after `kilamu verify`. For a failing test or error, use `kilamu-code:investigate`; ' +
  'for "what is affected if X changes", use `kilamu-code:understand-codebase`. Skip Kilamu for small single-file edits.';

/**
 * SessionStart output: `additionalContext` for the model (the hint or the execution orientation) and
 * `systemMessage` for the user (the Kilamu banner, per `terminal.verbosity`; see session-banner.ts).
 * The banner never changes what the model is told, and a failure building it only drops the banner.
 */
async function sessionOutput(app: CoreApp, source: string, context: string | null, reconciled: number): Promise<HookOutcome> {
  let banner: string | null = null;
  try {
    const paths = app.rt.paths;
    const verbosity = resolveTerminalConfig(paths).verbosity;
    const ex = app.executions.activeExecution();
    const sum = ex ? app.executions.summary(ex.id) : null;
    const detailed = verbosity === 'verbose' || verbosity === 'debug';
    // Loaded only for the detailed banner: it pulls in the statusline module.
    const installed = detailed ? (await import('./statusline.ts')).statuslineDiagnostic(paths.root).status === 'ok' : true;
    banner = sessionBanner({
      source, verbosity, version: kilamuVersion(),
      telemetry: app.rt.config.telemetry.enabled ? 'on' : 'off', hooks: activeHookIds(app.rt.config).length,
      preset: resolveHudConfig(paths).preset, statuslineInstalled: installed,
      execution: ex && sum ? {
        objective: ex.objective, verified: sum.verified, total: sum.total, blocked: sum.blocked.length,
        running: sum.tasks.filter((t) => t.status === 'RUNNING' || t.status === 'VERIFYING').length,
      } : null,
      reconciled,
    });
  } catch {
    // no banner this time
  }
  if (!context && !banner) return { exitCode: 0 };
  const out: Record<string, unknown> = {};
  if (context) out.hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: context };
  if (banner) out.systemMessage = banner;
  return { stdout: JSON.stringify(out), exitCode: 0 };
}

export async function sessionStart(app: CoreApp, p: Payload): Promise<HookOutcome> {
  const sid = s(p.session_id);
  if (sid) {
    app.setSessionId(sid);
    exportSessionEnv(sid);
    app.executions.clearSessionEnd(sid);
  }
  const source = s(p.source) ?? 'startup';
  const active = app.executions.listExecutions({ status: 'ACTIVE', limit: 10 });
  if (!active.length) {
    if (!app.rt.config.hints.sessionStart) return sessionOutput(app, source, null, 0);
    app.events.emit('hook.session_start', { source, hint: true }, {});
    return sessionOutput(app, source, ENGAGEMENT_HINT, 0);
  }
  // New process (startup/resume): agents from the previous process are gone → reconcile.
  // compact/clear/fork keep the process; only re-orient.
  let recon: ReconcileReport | null = null;
  if (source === 'startup' || source === 'resume') {
    // Only tasks of this session (restarted process) or of ended/silent sessions
    // are released; another live session's agents are left alone.
    for (const ex of active) {
      const r = await reconcileExecution(app.executions, app.rt.paths.root, ex.id, sid, {
        restartedSession: sid,
        endedAt: (x) => app.executions.sessionEndedAt(x),
      });
      if (ex.id === active[0]!.id) recon = r;
    }
  }
  let text = orientation(app.executions.summary(active[0]!.id), recon);
  if (active.length > 1) text += `\n(${active.length - 1} other ACTIVE execution(s): kilamu execution list)`;
  app.events.emit('hook.session_start', { source, reconciled: recon?.reconciled.length ?? 0 }, { executionId: active[0]!.id });
  return sessionOutput(app, source, text, recon?.reconciled.length ?? 0);
}

export function preCompact(app: CoreApp, p: Payload): HookOutcome {
  const ex = app.executions.activeExecution();
  if (!ex) return { exitCode: 0 };
  const summary = app.executions.summary(ex.id);
  app.executions.addCheckpoint({
    executionId: ex.id, taskId: null, kind: 'pre-compact', gitHead: null,
    data: { trigger: s(p.trigger), counts: summary.counts, verified: summary.verified, total: summary.total },
  });
  // Plain stdout on exit 0 becomes compaction-summary instructions (documented, ≤ 10K chars).
  return { stdout: compactionInstructions(summary).slice(0, 9_500), exitCode: 0 };
}

/** Record that a session ended so the next SessionStart may reconcile its orphaned tasks. */
export function sessionEnd(app: CoreApp, p: Payload): HookOutcome {
  const sid = s(p.session_id);
  if (sid && /^[A-Za-z0-9_-]{1,128}$/.test(sid)) app.executions.markSessionEnded(sid, s(p.reason));
  return { exitCode: 0 };
}

export function taskCompleted(app: CoreApp, p: Payload): HookOutcome {
  const subject = s(p.task_subject) ?? '';
  const m = TASK_SUBJECT_TAG.exec(subject);
  if (!m) return { exitCode: 0 }; // not a Kilamu-tracked task
  const [, execId, taskId] = m;
  // Qualified tag → that execution only; legacy tag → every ACTIVE execution containing the task
  // (the gate holds if ANY of them is not done).
  const candidates = execId ? [execId] : app.executions.listExecutions({ status: 'ACTIVE', limit: 50 }).map((e) => e.id);
  const statuses: string[] = [];
  for (const id of candidates) {
    try {
      statuses.push(app.executions.getTask(id, taskId!).status);
    } catch {
      // task not in this execution
    }
  }
  const status = statuses.find((x) => x !== 'VERIFIED' && x !== 'CANCELLED') ?? null;
  if (status === null) return { exitCode: 0 };
  return {
    stderr: `Kilamu task ${taskId} is ${status}, not VERIFIED. Run \`kilamu task submit ${taskId}${execId ? ` --exec ${execId}` : ''} --summary "…"\` and \`kilamu verify ${taskId}${execId ? ` --exec ${execId}` : ''}\`; mark this task complete only after verification passes.`,
    exitCode: 2,
  };
}

/** Claude Code's Bash read-back window: `BASH_MAX_OUTPUT_LENGTH` (default 30,000, hard ceiling 150,000). */
export function bashOutputCap(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.BASH_MAX_OUTPUT_LENGTH);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 150_000) : 30_000;
}

export async function postToolUse(app: CoreApp, p: Payload): Promise<HookOutcome> {
  const cfg = app.rt.config.context;
  if (!cfg.compressToolOutput || p.tool_name !== 'Bash') return { exitCode: 0 };
  const resp = (typeof p.tool_response === 'object' && p.tool_response !== null ? p.tool_response : {}) as Record<string, unknown>;
  if (resp.isImage === true) return { exitCode: 0 };
  const out = [s(resp.stdout), s(resp.stderr)].filter(Boolean).join('\n');
  if (out.length < cfg.compressThresholdChars) return { exitCode: 0 };
  // At Claude Code's read-back cap the hook only sees the head of the output, while Claude Code itself saves
  // the full output to a file and points the model at it. Replacing it there would lose the tail (seen live).
  if (out.length >= bashOutputCap()) return { exitCode: 0 };
  const input = (typeof p.tool_input === 'object' && p.tool_input !== null ? p.tool_input : {}) as Record<string, unknown>;
  const command = s(input.command) ?? 'bash';
  // Loaded on demand: compression is opt-in, and every other hook should not pay for these modules.
  const [{ compressAndStore, renderSummary }, { ArtifactStore }] = await Promise.all([import('../context/compress.ts'), import('../context/artifacts.ts')]);
  const summary = compressAndStore(new ArtifactStore(app.rt), out, { source: command.slice(0, 200), command: command.slice(0, 200), kind: 'command-output' });
  const text = `${fenceUntrusted(`compressed output of ${command.slice(0, 80)}`, renderSummary(summary))}\n[Kilamu compressed ${out.length} chars of output; full text: kilamu artifact show ${summary.artifactId}]`;
  // Built-in tools take a replacement only in their own output shape (Bash: stdout/stderr/interrupted/isImage);
  // anything else is silently ignored by Claude Code. Verified live 2026-11-29: a plain string was dropped.
  const updatedToolOutput = { stdout: text, stderr: '', interrupted: resp.interrupted === true, isImage: false };
  return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput } }), exitCode: 0 };
}

const HANDLERS: Record<string, (app: CoreApp, p: Payload) => HookOutcome | Promise<HookOutcome>> = {
  'session-start': sessionStart,
  'pre-compact': preCompact,
  'task-completed': taskCompleted,
  'post-tool-use': postToolUse,
  'session-end': sessionEnd,
};

/** Event names with a handler; must equal `HOOK_EVENTS` in hook-gate.ts (asserted by a test). */
export const HANDLED_EVENTS: readonly string[] = Object.keys(HANDLERS);

/**
 * Entry for `kilamu hook <event>`; reads the hook JSON from stdin unless given. `preludeDone` means
 * the caller (cli.ts) already ran `hookPrelude` and it said the full handler must run.
 */
export async function runHook(event: string, rawInput?: string, opts: { preludeDone?: boolean } = {}): Promise<HookOutcome> {
  const handler = Object.hasOwn(HANDLERS, event) ? HANDLERS[event] : undefined;
  if (!handler) return { stderr: `kilamu: unknown hook event ${event}`, exitCode: 1 };
  let parsed: Payload | null;
  try {
    parsed = parsePayload(rawInput ?? (await readStdin(4 * 1024 * 1024)));
  } catch {
    return { exitCode: 0 };
  }
  const early = opts.preludeDone ? null : hookPrelude(event, parsed);
  if (early || !parsed) return early ?? { exitCode: 0 };
  const payload = parsed;
  const root = projectRoot(payload);
  const paths = projectPaths(root);
  let app: CoreApp | null = null;
  const started = performance.now();
  let out: HookOutcome | null = null;
  try {
    app = CoreApp.open(root);
    out = await handler(app, payload);
    return out;
  } catch (e) {
    new Logger(paths.logsDir, 'hook').error('hook.failed', { event, error: (e as Error).message.slice(0, 300) });
    return { exitCode: 0 };
  } finally {
    if (app) {
      // Session telemetry: this hook's execution, plus the platform event for the events only this
      // handler receives (the async telemetry hook is not registered on them, so nothing is counted twice).
      // A completion the verification gate blocked (exit 2) did not happen, so it is not recorded as one.
      // Guarded separately: telemetry must never change the outcome computed above.
      try {
        const platform = PLATFORM_EVENTS[event];
        // What Claude Code actually got: a handler that threw returned exit 0, so its completion went through.
        const happened = platform !== undefined && !(event === 'task-completed' && (out?.exitCode ?? 0) !== 0);
        observeHook(app.rt, event, payload, out !== null, performance.now() - started, happened ? { platform: true, fallbackEvent: platform, prune: event === 'session-start' } : {});
      } catch {
        // observeHook never throws; this guards future changes
      }
    }
    app?.close();
  }
}

/** Kilamu hook events whose platform event session telemetry records here (CLI name → Claude Code name). */
const PLATFORM_EVENTS: Record<string, string> = { 'session-start': 'SessionStart', 'session-end': 'SessionEnd', 'task-completed': 'TaskCompleted' };
