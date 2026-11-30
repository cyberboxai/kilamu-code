import { statSync } from 'node:fs';
import { HUD_PRESETS, resolveHudConfig, resolveTerminalConfig, setConfigValue, setUserConfigValue, VERBOSITY_LEVELS, type TerminalConfig } from '../core/config.ts';
import { KilamuError } from '../core/errors.ts';
import { projectPaths, type ProjectPaths } from '../core/paths.ts';
import { isInitialized } from '../core/trust.ts';
import { UsageStore } from '../cost/usage.ts';
import { CoreApp } from '../core-app.ts';
import { DASHBOARD_VIEWS, health, renderDashboard, type DashboardView } from '../observability/hud/dashboard.ts';
import { gitInfo, gitProbeAllowed, readHeadBranch } from '../observability/hud/git.ts';
import type { HudModel } from '../observability/hud/layout.ts';
import { hudCacheDir, kilamuVersion } from '../observability/hud/model.ts';
import { loadNativeSnapshot } from '../observability/hud/native-store.ts';
import { parseNative } from '../observability/hud/native.ts';
import { detectGlyphMode, resolveColor, resolveGlyphs } from '../observability/hud/theme.ts';
import { openTelemetryDb } from '../observability/session-telemetry/db.ts';
import { activeHookIds, scopeHooksToConfig } from '../observability/session-telemetry/observe.ts';
import { TelemetryStore } from '../observability/session-telemetry/store.ts';
import { fromKilamuEvent, fromTelemetry, VERBOSITY_RANK, type LogEntry, type Verbosity } from '../observability/terminal-logger/entries.ts';
import { renderLog } from '../observability/terminal-logger/render.ts';
import { flag, parseSub, str } from './args.ts';
import type { CommandResult } from './output.ts';
import { cmdStatuslineAdmin, executionState, hudConfigDiagnostic, statuslineDiagnostic } from './statusline.ts';
import { resolveSession } from './telemetry-command.ts';

const USAGE = `usage: kilamu hud <command>
  show [--view full|analytics|verbose] [--session id]     session dashboard
  watch [--view …] [--interval S]                          live dashboard (second terminal; Ctrl+C stops)
  log [--verbosity quiet|normal|verbose|debug] [--limit N] [--only TAG,…] [--follow] [--session id]
  preset minimal|focused|full [--scope project|user]      statusline preset
  verbosity quiet|normal|verbose|debug [--scope project|user]
  diagnostics                                              is the HUD working, and why not
  reset --yes                                              clear this session's counters
  setup | uninstall [--scope project|user] [--dry-run] [--force]   install or remove the statusline`;

const OPTIONS = {
  view: { type: 'string' }, session: { type: 'string' }, interval: { type: 'string' }, verbosity: { type: 'string' },
  limit: { type: 'string' }, only: { type: 'string' }, follow: { type: 'boolean' }, scope: { type: 'string' },
  yes: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' },
} as const;

function requireInit(paths: ProjectPaths): void {
  if (!isInitialized(paths)) {
    throw new KilamuError('NOT_INITIALIZED', `Kilamu Code is not initialized for ${paths.root}: the dashboard and log need session telemetry (kilamu init). The statusline itself works without it.`);
  }
}

function terminalSettings(paths: ProjectPaths): TerminalConfig {
  return resolveTerminalConfig(isInitialized(paths) ? paths : null);
}

/** Usable output width for long-running views: the terminal's, else COLUMNS, else 80. */
function outputWidth(): number {
  const cols = process.stdout.columns ?? Number(process.env.COLUMNS);
  return Number.isInteger(cols) && cols > 0 ? cols : 80;
}

/** Colour only on a terminal: inside a Claude Code tool result ANSI codes are noise. */
function useColor(t: TerminalConfig): boolean {
  return process.stdout.isTTY === true && resolveColor(t.colors);
}

interface Dashboard {
  model: HudModel;
  nativeAt: number | null;
  sessionId: string | null;
}

/** The dashboard model: the session's last statusline snapshot, git, its telemetry and the active execution. */
function buildDashboard(paths: ProjectPaths, sessionArg: string | undefined): Dashboard {
  let app: CoreApp | null = null;
  let tdb: ReturnType<typeof openTelemetryDb> | null = null;
  try {
    app = CoreApp.open(paths.root);
    tdb = openTelemetryDb(paths);
    const store = new TelemetryStore(tdb);
    const sid = resolveSession(app.rt, store, sessionArg);
    const snap = sid ? loadNativeSnapshot(tdb, sid) : null;
    const hud = resolveHudConfig(paths);
    const nowMs = Date.now();
    const model: HudModel = {
      nowMs, kilamuVersion: kilamuVersion(), native: snap?.native ?? parseNative(null),
      git: !hud.show.git ? null : gitProbeAllowed(paths.root, paths.root) ? gitInfo(paths.root, { ttlMs: hud.gitTtlSec * 1000, cacheDir: hudCacheDir(), nowMs }) : readHeadBranch(paths.root),
      telemetry: { state: app.rt.config.telemetry.enabled ? 'error' : 'off', snapshot: null },
      execution: null, budgetPct: null,
    };
    const usage = new UsageStore(tdb);
    Object.assign(model, executionState(app, usage, sid ? usage.latest(sid) : null));
    if (sid && app.rt.config.telemetry.enabled) {
      const t = store.snapshot(sid);
      scopeHooksToConfig(t.hooks, app.rt.config);
      model.telemetry = { state: 'on', snapshot: t };
    }
    return { model, nativeAt: snap?.at ?? null, sessionId: sid };
  } finally {
    tdb?.close();
    app?.close();
  }
}

function parseView(v: string | undefined): DashboardView {
  const view = v ?? 'full';
  if (!(DASHBOARD_VIEWS as readonly string[]).includes(view)) throw new KilamuError('USAGE', `--view must be one of ${DASHBOARD_VIEWS.join(', ')}`);
  return view as DashboardView;
}

function renderShow(paths: ProjectPaths, view: DashboardView, session: string | undefined): { data: unknown; text: string } {
  const d = buildDashboard(paths, session);
  const t = terminalSettings(paths);
  const lines = renderDashboard(d.model, { view, glyphs: resolveGlyphs(t.glyphs), color: useColor(t), width: outputWidth(), nativeAt: d.nativeAt });
  return { data: { sessionId: d.sessionId, health: health(d.model), statuslineCapturedAt: d.nativeAt, model: d.model }, text: lines.join('\n') };
}

const HIDE: Record<Verbosity, 'none' | 'hooks' | 'routine' | 'lifecycle'> = { quiet: 'lifecycle', normal: 'routine', verbose: 'hooks', debug: 'none' };

interface LogCursor {
  sessionId: string | null;
  /** The session's first telemetry event: Kilamu events before it belong to earlier sessions. */
  since: string | null;
  t: number;
  k: number;
}

/**
 * Log entries for one session: its telemetry, plus Kilamu's own events of the executions this session
 * created or worked on (never another session's). Routine events the verbosity would hide are dropped in
 * the query, both sources are cut to the same time window, and `limit` applies to the merged result.
 */
function collectEntries(paths: ProjectPaths, cursor: LogCursor, sessionArg: string | undefined, limit: number, verbosity: Verbosity, only: string[] | null = null): { entries: LogEntry[]; cursor: LogCursor } {
  let app: CoreApp | null = null;
  let tdb: ReturnType<typeof openTelemetryDb> | null = null;
  try {
    app = CoreApp.open(paths.root);
    tdb = openTelemetryDb(paths);
    const store = new TelemetryStore(tdb);
    const sid = cursor.sessionId ?? resolveSession(app.rt, store, sessionArg);
    if (!sid) return { entries: [], cursor };
    const since = cursor.since ?? store.sessionInfo(sid)?.firstAt ?? null;
    const tel = store.recentEvents(sid, limit, cursor.t, HIDE[verbosity]);
    const kil = since
      ? app.executions.executionsForSession(sid).flatMap((id) => app!.events.tail({ executionId: id, limit })).filter((e) => e.id > cursor.k && e.at >= since)
      : [];
    kil.sort((x, y) => x.id - y.id);
    const kilCut = kil.slice(-limit);
    // A source that hit the limit was truncated: drop the other source's entries older than its oldest one.
    const floor = [tel.length >= limit ? tel[0]?.at : undefined, kil.length > limit ? kilCut[0]?.at : undefined].filter((x): x is string => !!x).sort().pop();
    const entries = [...tel.map(fromTelemetry), ...kilCut.map(fromKilamuEvent)]
      .filter((e): e is LogEntry => e !== null && (!floor || e.at >= floor) && VERBOSITY_RANK[e.level] <= VERBOSITY_RANK[verbosity] && (!only || only.includes(e.tag)))
      .sort((x, y) => x.at.localeCompare(y.at) || x.id.localeCompare(y.id))
      .slice(-limit);
    return {
      entries,
      cursor: { sessionId: sid, since, t: tel.reduce((m, e) => Math.max(m, e.id), cursor.t), k: kil.reduce((m, e) => Math.max(m, e.id), cursor.k) },
    };
  } finally {
    tdb?.close();
    app?.close();
  }
}

function positiveInt(v: string | undefined, def: number, max: number, what: string): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new KilamuError('USAGE', `${what} must be an integer 1..${max}`);
  return n;
}

/**
 * Run `tick` every `intervalMs` until Ctrl+C, which also cuts the current wait short. A tick that fails
 * (a locked database, an invalid config being edited) prints its error and the loop carries on.
 */
async function loop(intervalMs: number, tick: () => void): Promise<void> {
  let stop = false;
  let wake: (() => void) | null = null;
  const onInt = () => {
    stop = true;
    wake?.();
  };
  process.on('SIGINT', onInt);
  try {
    while (!stop) {
      try {
        tick();
      } catch (e) {
        process.stderr.write(`kilamu: ${(e as Error).message.slice(0, 300)}\n`);
      }
      if (stop) break;
      await new Promise<void>((r) => {
        const t = setTimeout(r, intervalMs);
        wake = () => {
          clearTimeout(t);
          r();
        };
      });
      wake = null;
    }
  } finally {
    process.off('SIGINT', onInt);
  }
}

function setScoped(paths: ProjectPaths, scope: string | undefined, key: string, value: string): string {
  if ((scope ?? 'project') === 'user') {
    setUserConfigValue(key, JSON.stringify(value));
    return 'user config (every project)';
  }
  if (scope !== undefined && scope !== 'project') throw new KilamuError('USAGE', '--scope must be project or user');
  requireInit(paths);
  setConfigValue(paths, key, JSON.stringify(value));
  return `project config (${paths.configFile})`;
}

function diagnostics(paths: ProjectPaths, sessionArg: string | undefined): CommandResult {
  const checks: Array<{ name: string; status: 'ok' | 'warn' | 'fail'; detail: string }> = [];
  checks.push({ name: 'kilamu version', status: kilamuVersion() ? 'ok' : 'warn', detail: kilamuVersion() ?? 'plugin manifest unreadable' });
  checks.push(statuslineDiagnostic(paths.root), hudConfigDiagnostic(paths.root));
  let term: TerminalConfig | null = null;
  try {
    term = terminalSettings(paths);
    checks.push({ name: 'terminal config', status: 'ok', detail: `verbosity ${term.verbosity}, glyphs ${term.glyphs} (auto → ${detectGlyphMode()}), colours ${term.colors ? 'on' : 'off'}${process.env.NO_COLOR ? ' (NO_COLOR set)' : ''}` });
  } catch (e) {
    checks.push({ name: 'terminal config', status: 'warn', detail: (e as Error).message.slice(0, 200) });
  }
  if (!isInitialized(paths)) {
    checks.push({ name: 'telemetry', status: 'warn', detail: 'project not initialised: statusline shows Claude Code data only (kilamu init for counters)' });
  } else {
    let app: CoreApp | null = null;
    let tdb: ReturnType<typeof openTelemetryDb> | null = null;
    try {
      app = CoreApp.open(paths.root);
      tdb = openTelemetryDb(paths);
      const cfg = app.rt.config;
      const store = new TelemetryStore(tdb);
      const sid = resolveSession(app.rt, store, sessionArg);
      const known = sid ? store.sessionInfo(sid) : null;
      const size = (() => {
        try {
          return `${Math.round(statSync(paths.telemetryDbFile).size / 1024)} KB`;
        } catch {
          return 'n/a';
        }
      })();
      if (!cfg.telemetry.enabled) checks.push({ name: 'telemetry', status: 'warn', detail: 'off (telemetry.enabled false): counters are unavailable' });
      else if (!known) checks.push({ name: 'telemetry', status: 'warn', detail: `on, but nothing recorded${sid ? ` for session ${sid}` : ''} yet: hooks run once the plugin is enabled in a Claude Code session in this project` });
      else {
        const s = known;
        const age = Math.round((Date.now() - Date.parse(s.lastAt)) / 1000);
        const snap = store.snapshot(s.sessionId);
        const active = activeHookIds(cfg);
        const silent = active.filter((id) => !snap.hooks.ids.includes(id));
        checks.push({ name: 'telemetry', status: 'ok', detail: `on; session ${s.sessionId}${process.env.KILAMU_SESSION_ID === s.sessionId ? ' (this session)' : ''}, ${s.events} events, last ${age}s ago; telemetry.db ${size}` });
        checks.push({ name: 'hooks', status: snap.hooks.failed ? 'warn' : 'ok', detail: `${active.length - silent.length}/${active.length} enabled Kilamu hooks seen this session${snap.hooks.failed ? `, ${snap.hooks.failed} failure(s): see .kilamu/logs` : ''}${silent.length ? `; not yet triggered: ${silent.slice(0, 6).join(', ')}${silent.length > 6 ? ', …' : ''}` : ''}` });
        const captured = loadNativeSnapshot(tdb, s.sessionId) !== null;
        checks.push({ name: 'statusline data', status: captured ? 'ok' : 'warn', detail: captured ? 'captured for that session' : 'none captured: is the statusline installed and showing?' });
      }
    } catch (e) {
      checks.push({ name: 'project state', status: 'fail', detail: `${(e as Error).message.slice(0, 240)}` });
    } finally {
      tdb?.close();
      app?.close();
    }
  }
  const icon = { ok: '[ok  ]', warn: '[warn]', fail: '[FAIL]' };
  return { data: { checks }, text: ['KILAMU HUD — DIAGNOSTICS', ...checks.map((c) => `${icon[c.status]} ${c.name}: ${c.detail}`)].join('\n') };
}

/** `kilamu hud …`. Local only: no model calls, no network. */
export async function cmdHud(root: string, argv: string[]): Promise<CommandResult> {
  const { sub, p } = parseSub(argv, OPTIONS);
  const paths = projectPaths(root);
  switch (sub) {
    case 'show': {
      requireInit(paths);
      return renderShow(paths, parseView(str(p, 'view')), str(p, 'session'));
    }
    case 'watch': {
      requireInit(paths);
      const view = parseView(str(p, 'view'));
      const interval = positiveInt(str(p, 'interval'), 2, 3600, '--interval');
      const tty = process.stdout.isTTY === true;
      await loop(interval * 1000, () => {
        const out = renderShow(paths, view, str(p, 'session')).text;
        process.stdout.write(tty ? `\u001b[H\u001b[2J${out}\n` : `${out}\n\n`);
      });
      return { data: null, text: '' };
    }
    case 'log': {
      requireInit(paths);
      const t = terminalSettings(paths);
      const v = (str(p, 'verbosity') ?? t.verbosity) as Verbosity;
      if (!(VERBOSITY_LEVELS as readonly string[]).includes(v)) throw new KilamuError('USAGE', `--verbosity must be one of ${VERBOSITY_LEVELS.join(', ')}`);
      const only = str(p, 'only')?.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean) ?? null;
      const limit = positiveInt(str(p, 'limit'), 200, 10_000, '--limit');
      const opts = { verbosity: v, color: useColor(t), timestamps: t.timestamps, groupRepeated: t.groupRepeated, glyphs: resolveGlyphs(t.glyphs), width: outputWidth() };
      // Verbosity and --only are applied before --limit, so the limit counts entries that are shown.
      const first = collectEntries(paths, { sessionId: null, since: null, t: 0, k: 0 }, str(p, 'session'), limit, v, only);
      let cursor = first.cursor; // the session is pinned from here on
      const lines = renderLog(first.entries, opts);
      if (!flag(p, 'follow')) {
        const hint = v === 'quiet' || v === 'normal' ? ' (more detail: --verbosity verbose)' : '';
        const text = cursor.sessionId ? (lines.length ? lines.join('\n') : `No activity for session ${cursor.sessionId} at verbosity ${v} yet${hint}.`) : 'No session telemetry recorded yet.';
        return { data: { sessionId: cursor.sessionId, verbosity: v, entries: first.entries }, text };
      }
      if (lines.length) process.stdout.write(`${lines.join('\n')}\n`);
      await loop(1000, () => {
        const next = collectEntries(paths, cursor, str(p, 'session'), 1000, v, only);
        cursor = next.cursor;
        const more = renderLog(next.entries, opts);
        if (more.length) process.stdout.write(`${more.join('\n')}\n`);
      });
      return { data: null, text: '' };
    }
    case 'preset': {
      const name = p.positionals[0];
      if (!name || !(HUD_PRESETS as readonly string[]).includes(name)) throw new KilamuError('USAGE', `usage: kilamu hud preset ${HUD_PRESETS.join('|')} [--scope project|user]`);
      const where = setScoped(paths, str(p, 'scope'), 'hud.preset', name);
      return { data: { preset: name, scope: str(p, 'scope') ?? 'project' }, text: `HUD preset set to ${name} in the ${where}. It applies on the next statusline refresh.` };
    }
    case 'verbosity': {
      const level = p.positionals[0];
      if (!level || !(VERBOSITY_LEVELS as readonly string[]).includes(level)) throw new KilamuError('USAGE', `usage: kilamu hud verbosity ${VERBOSITY_LEVELS.join('|')} [--scope project|user]`);
      const where = setScoped(paths, str(p, 'scope'), 'terminal.verbosity', level);
      return { data: { verbosity: level, scope: str(p, 'scope') ?? 'project' }, text: `Terminal verbosity set to ${level} in the ${where}.` };
    }
    case 'diagnostics':
      return diagnostics(paths, str(p, 'session'));
    case 'reset': {
      requireInit(paths);
      let app: CoreApp | null = null;
      let tdb: ReturnType<typeof openTelemetryDb> | null = null;
      try {
        app = CoreApp.open(root);
        tdb = openTelemetryDb(paths);
        const store = new TelemetryStore(tdb);
        const sid = resolveSession(app.rt, store, str(p, 'session'));
        if (!sid) throw new KilamuError('NOT_FOUND', 'No session to reset');
        if (!flag(p, 'yes')) return { data: { session: sid, wouldReset: true }, text: `Would clear the counters and statusline snapshot of session ${sid}. Re-run with --yes.` };
        const n = store.resetSession(sid); // also deletes the statusline snapshot
        return { data: { session: sid, eventsDeleted: n }, text: `Cleared ${n} telemetry event(s), the counters and the statusline snapshot of session ${sid}.` };
      } finally {
        tdb?.close();
        app?.close();
      }
    }
    case 'setup':
    case 'uninstall': {
      const args = [sub === 'setup' ? 'install' : 'uninstall'];
      if (str(p, 'scope')) args.push('--scope', str(p, 'scope')!);
      if (flag(p, 'dry-run')) args.push('--dry-run');
      if (flag(p, 'force')) args.push('--force');
      return cmdStatuslineAdmin(root, args);
    }
    default:
      throw new KilamuError('USAGE', USAGE);
  }
}
