import { KilamuError } from '../core/errors.ts';
import { getMeta } from '../persistence/db.ts';
import { openTelemetryDb } from '../observability/session-telemetry/db.ts';
import { scopeHooksToConfig } from '../observability/session-telemetry/observe.ts';
import { SESSION_ID } from '../observability/session-telemetry/schema.ts';
import { TelemetryStore, type TelemetrySnapshot } from '../observability/session-telemetry/store.ts';
import { openRuntime, type Runtime } from '../runtime.ts';
import { flag, parseSub, str } from './args.ts';
import type { CommandResult } from './output.ts';

const USAGE = 'usage: kilamu telemetry [show|sessions|reset|prune] [--session <id>] [--limit N] [--yes]';

/**
 * The session to report: --session, else this process's session (KILAMU_SESSION_ID, exported by the
 * SessionStart hook), else the session the statusline or a hook saw last, else the most recently
 * active telemetry session. Null when none is known.
 */
export function resolveSession(rt: Runtime, store: TelemetryStore, explicit: string | undefined): string | null {
  if (explicit !== undefined) {
    if (!SESSION_ID.test(explicit)) throw new KilamuError('USAGE', '--session must be a Claude Code session id');
    return explicit;
  }
  const env = process.env.KILAMU_SESSION_ID;
  if (env && SESSION_ID.test(env)) return env;
  const seen = getMeta(rt.db, 'last_session_id');
  if (seen && SESSION_ID.test(seen)) return seen;
  return store.sessions(1)[0]?.sessionId ?? null;
}

function renderSnapshot(s: TelemetrySnapshot): string {
  const sub = s.subagents;
  const lines = [
    `Session ${s.sessionId}${s.session ? ` (first event ${s.session.firstAt}, ${s.session.events} events, ${s.session.resumes} resume(s), ${s.session.compactions} compaction(s))` : ' (no telemetry recorded)'}`,
    `Tools      ${s.tools.calls} calls (${s.tools.ok} ok, ${s.tools.failed} failed), ${s.tools.unique} distinct${s.tools.avgDurationMs !== null ? `, avg ${s.tools.avgDurationMs} ms` : ''}`,
    ...(s.tools.top.length ? [`           top: ${s.tools.top.map((t) => `${t.name} ${t.calls}`).join(', ')}`] : []),
    `Skills     ${s.skills.unique} used, ${s.skills.calls} invocation(s)${s.skills.last ? `, last ${s.skills.last}` : ''}`,
    `MCP        ${s.mcp.servers} server(s), ${s.mcp.tools} tool(s), ${s.mcp.calls} call(s), ${s.mcp.failed} failed${s.mcp.lastServer ? `, last ${s.mcp.lastServer}` : ''}`,
    `Subagents  ${sub.active} active / ${sub.total} spawned, ${sub.completed} completed${sub.avgDurationMs !== null ? `, avg ${Math.round(sub.avgDurationMs / 1000)} s` : ''}`,
    `Teammates  ${s.teammates.total} seen (${s.teammates.active} active, ${s.teammates.idle} idle), ${s.teammates.teams} team name(s)`,
    `Tasks      ${s.tasks.total} created (Claude Code task list), ${s.tasks.completed} completed`,
    `Hooks      ${s.hooks.unique}/${s.hooks.registered} Kilamu hooks triggered, ${s.hooks.calls} execution(s), ${s.hooks.failed} failed`,
  ];
  return lines.join('\n');
}

/** `kilamu telemetry`: inspect, reset or prune local session telemetry. Opens only the runtime. */
export function cmdTelemetry(root: string, argv: string[]): CommandResult {
  const { sub, p } = parseSub(argv, { session: { type: 'string' }, yes: { type: 'boolean' }, limit: { type: 'string' } });
  const rt = openRuntime({ root });
  let tdb: ReturnType<typeof openTelemetryDb> | null = null;
  try {
    tdb = openTelemetryDb(rt.paths);
    const store = new TelemetryStore(tdb);
    const enabled = rt.config.telemetry.enabled;
    switch (sub ?? 'show') {
      case 'show': {
        const sid = resolveSession(rt, store, str(p, 'session'));
        if (!sid) return { data: { enabled, session: null }, text: enabled ? 'No session telemetry recorded yet.' : 'Session telemetry is off (kilamu config set telemetry.enabled true).' };
        const snap = store.snapshot(sid);
        scopeHooksToConfig(snap.hooks, rt.config);
        return { data: { enabled, label: 'MEASURED', snapshot: snap }, text: `${enabled ? '' : 'Session telemetry is off; showing what was recorded before.\n'}${renderSnapshot(snap)}` };
      }
      case 'sessions': {
        const limit = Number(str(p, 'limit') ?? 20);
        const list = store.sessions(Number.isInteger(limit) && limit > 0 ? limit : 20);
        return { data: { sessions: list }, text: list.length ? list.map((s) => `${s.sessionId}  last ${s.lastAt}  ${s.events} events${s.endedAt ? '  ended' : ''}`).join('\n') : 'No session telemetry recorded yet.' };
      }
      case 'reset': {
        const sid = resolveSession(rt, store, str(p, 'session'));
        if (!sid) throw new KilamuError('NOT_FOUND', 'No session to reset');
        if (!flag(p, 'yes')) return { data: { session: sid, wouldReset: true }, text: `Would delete the telemetry of session ${sid}. Re-run with --yes.` };
        const n = store.resetSession(sid);
        return { data: { session: sid, eventsDeleted: n }, text: `Deleted ${n} telemetry event(s) and the counters of session ${sid}.` };
      }
      case 'prune': {
        const r = store.prune(rt.config.telemetry.retentionDays);
        return { data: r, text: `Pruned ${r.sessions} session(s) idle for more than ${rt.config.telemetry.retentionDays} days and ${r.events} event(s).` };
      }
      default:
        throw new KilamuError('USAGE', USAGE);
    }
  } finally {
    tdb?.close();
    rt.close();
  }
}
