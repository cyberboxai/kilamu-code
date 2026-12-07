import { getMeta, parseJson, setMeta, tx, type Db } from '../../persistence/db.ts';
import { validateEvent, type ResourceUpdate, type TelemetryEvent } from './schema.ts';

/**
 * Kilamu-owned hook handlers, one id per entry in hooks/hooks.json (asserted by a test). The
 * telemetry recorder is registered once per observed event, so its id carries the event name.
 */
export const KILAMU_HOOK_IDS: readonly string[] = [
  'session-start', 'pre-compact', 'task-completed', 'post-tool-use', 'track-read', 'session-end', 'guard', 'preflight', 'adopted-pretool',
  'telemetry:PostToolUse', 'telemetry:PostToolUseFailure', 'telemetry:SubagentStart', 'telemetry:SubagentStop',
  'telemetry:TaskCreated', 'telemetry:TeammateIdle', 'telemetry:UserPromptExpansion', 'telemetry:PostCompact',
];

/** Events kept per session; older ones are dropped at prune time (counters live in resources and stay exact). */
export const MAX_EVENTS_PER_SESSION = 20_000;

interface KindRow {
  kind: string;
  n: number;
  calls: number;
  failures: number;
  dur: number;
  timed: number;
  running: number;
  completed: number;
  failed: number;
  idle: number;
  active: number;
}

interface ResourceRow {
  kind: string;
  resource_id: string;
  name: string;
  state: string;
  calls: number;
  failures: number;
  first_at: string;
  last_at: string;
  ended_at: string | null;
  meta_json: string;
}

interface SessionRow {
  session_id: string;
  first_at: string;
  last_at: string;
  ended_at: string | null;
  end_reason: string | null;
  starts: number;
  resumes: number;
  compactions: number;
  events: number;
}

export interface Counter {
  /** Distinct resources (tool names, skills, servers, ...). */
  unique: number;
  /** Invocations. */
  calls: number;
  failed: number;
}

export interface LifecycleCounter {
  /** Distinct resources ever seen this session. */
  total: number;
  active: number;
  completed: number;
  failed: number;
}

export interface SubagentInfo {
  id: string;
  type: string;
  state: string;
  model: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
}

export interface TelemetrySnapshot {
  sessionId: string;
  session: { firstAt: string; lastAt: string; endedAt: string | null; endReason: string | null; starts: number; resumes: number; compactions: number; events: number } | null;
  tools: Counter & { ok: number; avgDurationMs: number | null; top: Array<{ name: string; calls: number; failed: number }> };
  skills: Counter & { last: string | null };
  mcp: { servers: number; tools: number; calls: number; failed: number; lastServer: string | null };
  subagents: LifecycleCounter & { avgDurationMs: number | null; recent: SubagentInfo[] };
  teammates: { total: number; active: number; idle: number; teams: number; recent: Array<{ name: string; state: string; team: string | null }> };
  tasks: LifecycleCounter;
  hooks: Counter & { registered: number; last: string | null; ids: string[] };
}

export interface RecentEvent {
  id: number;
  at: string;
  source: string;
  category: string;
  event: string;
  status: string;
  agentId: string | null;
  durationMs: number | null;
  data: Record<string, unknown>;
}

const EMPTY_KIND: KindRow = { kind: '', n: 0, calls: 0, failures: 0, dur: 0, timed: 0, running: 0, completed: 0, failed: 0, idle: 0, active: 0 };

function meta(r: ResourceUpdate): string {
  return JSON.stringify(r.meta ?? {});
}

/**
 * Wall time between two hook-observed timestamps. Each is taken when the hook process records the event
 * (after Node start-up, about 0.5 s), so durations carry that jitter. When the stop was processed before
 * the start (async hooks finish in any order) the two collapse and the duration is unknown: null, not 0.
 */
function durationOf(start: string, end: string | null): number | null {
  if (!end) return null;
  const d = Date.parse(end) - Date.parse(start);
  return Number.isFinite(d) && d > 0 ? d : null;
}

/** Retention runs at most this often (it is called from the synchronous SessionStart hook). */
export const PRUNE_INTERVAL_MS = 24 * 3_600_000;

/**
 * Session telemetry persistence. Writers are short-lived hook processes running concurrently (WAL,
 * busy_timeout); each batch (one hook's events) is one IMMEDIATE transaction, so the ledger, the resource counters and the
 * session row never disagree. Readers (statusline, `kilamu hud`) touch only the small resource and
 * session tables, never scan the ledger.
 */
export class TelemetryStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Record one event. Returns false when it was a duplicate delivery (nothing counted twice). */
  record(e: TelemetryEvent): boolean {
    return this.recordAll([e]) === 1;
  }

  /**
   * Record a batch in ONE transaction (one lock wait for a synchronous hook). Every event is validated
   * before anything is written. Returns how many were new (duplicates are ignored).
   */
  recordAll(events: TelemetryEvent[]): number {
    if (!events.length) return 0;
    for (const e of events) validateEvent(e);
    return tx(this.db, () => {
      let n = 0;
      for (const e of events) if (this.recordInTx(e)) n++;
      return n;
    });
  }

  private recordInTx(e: TelemetryEvent): boolean {
    const ins = this.db
      .prepare(
        `INSERT OR IGNORE INTO telemetry_events(session_id, dedup_key, at, source, category, event, status, agent_id, duration_ms, data_json)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(e.sessionId, e.dedupKey, e.at, e.source, e.category, e.event, e.status, e.agentId, e.durationMs === null ? null : Math.round(e.durationMs), JSON.stringify(e.data));
    if (Number(ins.changes) === 0) {
      this.upgradeToFailure(e);
      return false;
    }
    for (const r of e.resources) this.applyResource(e, r);
    this.applySession(e);
    return true;
  }

  /**
   * A call first seen as successful and later reported failed under the same correlation id (for
   * example PostToolUse with an error string, then PostToolUseFailure) is counted once, as failed.
   */
  private upgradeToFailure(e: TelemetryEvent): void {
    if (e.status !== 'failed') return;
    const prev = this.db.prepare('SELECT status FROM telemetry_events WHERE session_id = ? AND dedup_key = ?').get(e.sessionId, e.dedupKey) as { status: string } | undefined;
    if (prev?.status !== 'ok') return;
    this.db.prepare("UPDATE telemetry_events SET status = 'failed', event = ?, data_json = ? WHERE session_id = ? AND dedup_key = ?").run(e.event, JSON.stringify(e.data), e.sessionId, e.dedupKey);
    for (const r of e.resources) {
      if (r.op !== 'call') continue;
      this.db.prepare('UPDATE telemetry_resources SET failures = failures + 1 WHERE session_id = ? AND kind = ? AND resource_id = ?').run(e.sessionId, r.kind, r.id);
    }
  }

  private applyResource(e: TelemetryEvent, r: ResourceUpdate): void {
    const key = [e.sessionId, r.kind, r.id] as const;
    const dur = r.durationMs ?? null;
    switch (r.op) {
      case 'call':
        this.db
          .prepare(
            `INSERT INTO telemetry_resources(session_id, kind, resource_id, name, state, calls, failures, duration_ms, timed_calls, first_at, last_at, meta_json)
             VALUES(?,?,?,?,'used',1,?,?,?,?,?,?)
             ON CONFLICT(session_id, kind, resource_id) DO UPDATE SET
               calls = calls + 1, failures = failures + excluded.failures,
               duration_ms = duration_ms + excluded.duration_ms, timed_calls = timed_calls + excluded.timed_calls,
               last_at = MAX(last_at, excluded.last_at), meta_json = json_patch(meta_json, excluded.meta_json)`,
          )
          .run(...key, r.name, r.ok === false ? 1 : 0, dur === null ? 0 : Math.round(dur), dur === null ? 0 : 1, e.at, e.at, meta(r));
        return;
      case 'start':
        this.db
          .prepare(
            `INSERT INTO telemetry_resources(session_id, kind, resource_id, name, state, first_at, last_at, meta_json)
             VALUES(?,?,?,?,'running',?,?,?)
             ON CONFLICT(session_id, kind, resource_id) DO UPDATE SET
               state = CASE WHEN state IN ('completed','failed') THEN state ELSE 'running' END,
               first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at),
               meta_json = json_patch(meta_json, excluded.meta_json)`,
          )
          .run(...key, r.name, e.at, e.at, meta(r));
        return;
      case 'end': {
        const state = r.ok === false ? 'failed' : 'completed';
        // An end delivered before its start (async hooks may finish out of order) creates the row.
        this.db
          .prepare(
            `INSERT INTO telemetry_resources(session_id, kind, resource_id, name, state, failures, first_at, last_at, ended_at, meta_json)
             VALUES(?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(session_id, kind, resource_id) DO UPDATE SET
               state = excluded.state, failures = failures + excluded.failures, ended_at = excluded.ended_at,
               last_at = MAX(last_at, excluded.last_at), meta_json = json_patch(meta_json, excluded.meta_json)`,
          )
          .run(...key, r.name, state, state === 'failed' ? 1 : 0, e.at, e.at, e.at, meta(r));
        return;
      }
      case 'state':
        this.db
          .prepare(
            `INSERT INTO telemetry_resources(session_id, kind, resource_id, name, state, first_at, last_at, meta_json)
             VALUES(?,?,?,?,?,?,?,?)
             ON CONFLICT(session_id, kind, resource_id) DO UPDATE SET
               state = CASE WHEN state IN ('completed','failed') THEN state ELSE excluded.state END,
               last_at = MAX(last_at, excluded.last_at), meta_json = json_patch(meta_json, excluded.meta_json)`,
          )
          .run(...key, r.name, r.state ?? 'active', e.at, e.at, meta(r));
        return;
      case 'meta':
        this.db
          .prepare('UPDATE telemetry_resources SET meta_json = json_patch(meta_json, ?), last_at = MAX(last_at, ?) WHERE session_id = ? AND kind = ? AND resource_id = ?')
          .run(meta(r), e.at, ...key);
        return;
    }
  }

  private applySession(e: TelemetryEvent): void {
    const s = e.session ?? {};
    const starts = s.started === 'startup' ? 1 : 0;
    const resumes = s.started === 'resume' ? 1 : 0;
    const began = s.started !== undefined ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO telemetry_sessions(session_id, first_at, last_at, ended_at, end_reason, starts, resumes, compactions, events)
         VALUES(?,?,?,?,?,?,?,?,1)
         ON CONFLICT(session_id) DO UPDATE SET
           first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at),
           starts = starts + excluded.starts, resumes = resumes + excluded.resumes,
           compactions = compactions + excluded.compactions, events = events + 1,
           ended_at = CASE WHEN excluded.ended_at IS NOT NULL THEN excluded.ended_at WHEN ? = 1 THEN NULL ELSE ended_at END,
           end_reason = CASE WHEN excluded.ended_at IS NOT NULL THEN excluded.end_reason WHEN ? = 1 THEN NULL ELSE end_reason END`,
      )
      .run(e.sessionId, e.at, e.at, s.ended ? e.at : null, s.ended ?? null, starts, resumes, s.compacted ? 1 : 0, began, began);
  }

  /** One session's row, or null. */
  sessionInfo(sessionId: string): { sessionId: string; firstAt: string; lastAt: string; events: number; endedAt: string | null } | null {
    const r = this.db.prepare('SELECT * FROM telemetry_sessions WHERE session_id = ?').get(sessionId) as SessionRow | undefined;
    return r ? { sessionId: r.session_id, firstAt: r.first_at, lastAt: r.last_at, events: r.events, endedAt: r.ended_at } : null;
  }

  /** Has this session recorded anything? */
  hasSession(sessionId: string): boolean {
    return this.db.prepare('SELECT 1 FROM telemetry_sessions WHERE session_id = ?').get(sessionId) !== undefined;
  }

  /** Materialized counters for one session: a handful of indexed queries over small tables. */
  snapshot(sessionId: string): TelemetrySnapshot {
    const kinds = new Map<string, KindRow>();
    const rows = this.db
      .prepare(
        `SELECT kind, COUNT(*) AS n, SUM(calls) AS calls, SUM(failures) AS failures, SUM(duration_ms) AS dur, SUM(timed_calls) AS timed,
                SUM(state = 'running') AS running, SUM(state = 'completed') AS completed, SUM(state = 'failed') AS failed,
                SUM(state = 'idle') AS idle, SUM(state = 'active') AS active
         FROM telemetry_resources WHERE session_id = ? GROUP BY kind`,
      )
      .all(sessionId) as unknown as KindRow[];
    for (const r of rows) kinds.set(r.kind, r);
    const k = (kind: string): KindRow => kinds.get(kind) ?? EMPTY_KIND;
    const last = new Map<string, string>();
    const lastRows = this.db
      .prepare(
        `SELECT kind, name FROM (
           SELECT kind, name, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY last_at DESC, rowid DESC) AS rn
           FROM telemetry_resources WHERE session_id = ? AND kind IN ('skill','mcp_server','hook'))
         WHERE rn = 1`,
      )
      .all(sessionId) as Array<{ kind: string; name: string }>;
    for (const r of lastRows) last.set(r.kind, r.name);
    const top = (this.db
      .prepare("SELECT name, calls, failures FROM telemetry_resources WHERE session_id = ? AND kind = 'tool' ORDER BY calls DESC, name LIMIT 5")
      .all(sessionId) as Array<{ name: string; calls: number; failures: number }>).map((r) => ({ name: r.name, calls: r.calls, failed: r.failures }));
    const subRows = this.db
      .prepare("SELECT * FROM telemetry_resources WHERE session_id = ? AND kind = 'subagent' ORDER BY first_at DESC LIMIT 10")
      .all(sessionId) as unknown as ResourceRow[];
    const durs = this.db
      .prepare("SELECT first_at, ended_at FROM telemetry_resources WHERE session_id = ? AND kind = 'subagent' AND ended_at IS NOT NULL")
      .all(sessionId) as Array<{ first_at: string; ended_at: string }>;
    const subDur = durs.map((d) => durationOf(d.first_at, d.ended_at)).filter((d): d is number => d !== null);
    const mateRows = this.db
      .prepare("SELECT * FROM telemetry_resources WHERE session_id = ? AND kind = 'teammate' ORDER BY last_at DESC LIMIT 10")
      .all(sessionId) as unknown as ResourceRow[];
    const sess = this.db.prepare('SELECT * FROM telemetry_sessions WHERE session_id = ?').get(sessionId) as SessionRow | undefined;
    const hookIds = (this.db.prepare("SELECT resource_id FROM telemetry_resources WHERE session_id = ? AND kind = 'hook' ORDER BY resource_id").all(sessionId) as Array<{ resource_id: string }>).map((r) => r.resource_id);
    const tool = k('tool');
    const lifecycle = (r: KindRow): LifecycleCounter => ({ total: r.n, active: r.running, completed: r.completed, failed: r.failed });
    return {
      sessionId,
      session: sess
        ? { firstAt: sess.first_at, lastAt: sess.last_at, endedAt: sess.ended_at, endReason: sess.end_reason, starts: sess.starts, resumes: sess.resumes, compactions: sess.compactions, events: sess.events }
        : null,
      tools: {
        unique: tool.n, calls: tool.calls ?? 0, failed: tool.failures ?? 0, ok: (tool.calls ?? 0) - (tool.failures ?? 0),
        avgDurationMs: tool.timed > 0 ? Math.round(tool.dur / tool.timed) : null,
        top,
      },
      skills: { unique: k('skill').n, calls: k('skill').calls ?? 0, failed: k('skill').failures ?? 0, last: last.get('skill') ?? null },
      mcp: { servers: k('mcp_server').n, tools: k('mcp_tool').n, calls: k('mcp_server').calls ?? 0, failed: k('mcp_server').failures ?? 0, lastServer: last.get('mcp_server') ?? null },
      subagents: {
        ...lifecycle(k('subagent')),
        avgDurationMs: subDur.length ? Math.round(subDur.reduce((a, b) => a + b, 0) / subDur.length) : null,
        recent: subRows.map((r) => {
          const m = parseJson<Record<string, unknown>>(r.meta_json, {});
          return { id: r.resource_id, type: r.name, state: r.state, model: typeof m.model === 'string' ? m.model : null, startedAt: r.first_at, endedAt: r.ended_at, durationMs: durationOf(r.first_at, r.ended_at) };
        }),
      },
      teammates: {
        total: k('teammate').n, active: k('teammate').active, idle: k('teammate').idle, teams: k('team').n,
        recent: mateRows.map((r) => {
          const m = parseJson<Record<string, unknown>>(r.meta_json, {});
          return { name: r.name, state: r.state, team: typeof m.team === 'string' ? m.team : null };
        }),
      },
      tasks: lifecycle(k('task')),
      hooks: { unique: k('hook').n, calls: k('hook').calls ?? 0, failed: k('hook').failures ?? 0, registered: KILAMU_HOOK_IDS.length, last: last.get('hook') ?? null, ids: hookIds },
    };
  }

  /**
   * Most recent ledger events of a session, oldest first (terminal log / `kilamu hud log`). `hide` drops
   * routine events in the query, before the limit applies, so a busy session's quieter views are not cut
   * short by events they would not show: `routine` hides successful tool/MCP calls, hook runs and idle
   * teammates (normal); `lifecycle` keeps only session start/end and compaction (quiet); `hooks` hides only
   * hook runs (verbose); `none` hides nothing (debug).
   */
  recentEvents(sessionId: string, limit: number, afterId = 0, hide: 'none' | 'hooks' | 'routine' | 'lifecycle' = 'none'): RecentEvent[] {
    const filter = hide === 'lifecycle'
      ? " AND event IN ('session_started', 'session_ended', 'compaction_completed')"
      : hide === 'routine'
      ? " AND event NOT IN ('hook_executed', 'teammate_idle') AND NOT (event = 'tool_completed' AND category IN ('tool', 'mcp'))"
      : hide === 'hooks' ? " AND event <> 'hook_executed'" : '';
    const rows = this.db
      .prepare(`SELECT * FROM telemetry_events WHERE session_id = ? AND id > ?${filter} ORDER BY id DESC LIMIT ?`)
      .all(sessionId, afterId, Math.max(1, Math.min(10_000, Math.floor(limit)))) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      id: r.id as number,
      at: r.at as string,
      source: r.source as string,
      category: r.category as string,
      event: r.event as string,
      status: r.status as string,
      agentId: (r.agent_id as string | null) ?? null,
      durationMs: (r.duration_ms as number | null) ?? null,
      data: parseJson<Record<string, unknown>>(r.data_json as string, {}),
    }));
  }

  /** Sessions with telemetry, most recently active first. */
  sessions(limit = 20): Array<{ sessionId: string; lastAt: string; events: number; endedAt: string | null }> {
    return (this.db.prepare('SELECT session_id, last_at, events, ended_at FROM telemetry_sessions ORDER BY last_at DESC LIMIT ?').all(Math.max(1, Math.floor(limit))) as unknown as SessionRow[])
      .map((r) => ({ sessionId: r.session_id, lastAt: r.last_at, events: r.events, endedAt: r.ended_at }));
  }

  /** Delete one session's telemetry (`kilamu telemetry reset`). Returns ledger rows removed. */
  resetSession(sessionId: string): number {
    return tx(this.db, () => {
      const n = Number(this.db.prepare('DELETE FROM telemetry_events WHERE session_id = ?').run(sessionId).changes);
      this.db.prepare('DELETE FROM telemetry_resources WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM telemetry_sessions WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM statusline_snapshots WHERE session_id = ?').run(sessionId);
      return n;
    });
  }

  /**
   * Retention: drop sessions idle for more than `retentionDays`, and cap each remaining session's ledger
   * at MAX_EVENTS_PER_SESSION (oldest first). Counters are unaffected by the cap; only a re-delivery of a
   * dropped event could then be counted again. Index-driven: only sessions whose event count can exceed
   * the cap are touched, so the cost does not grow with the size of the ledger.
   */
  prune(retentionDays: number, now = Date.now()): { sessions: number; events: number } {
    const cutoff = new Date(now - retentionDays * 86_400_000).toISOString();
    return tx(this.db, () => {
      const idle = 'SELECT session_id FROM telemetry_sessions WHERE last_at < ?';
      const sessions = (this.db.prepare(`SELECT COUNT(*) AS n FROM (${idle})`).get(cutoff) as { n: number }).n;
      let events = Number(this.db.prepare(`DELETE FROM telemetry_events WHERE session_id IN (${idle})`).run(cutoff).changes);
      this.db.prepare(`DELETE FROM telemetry_resources WHERE session_id IN (${idle})`).run(cutoff);
      // Statusline usage samples share the retention policy: whole idle sessions only, so an old but still
      // active execution keeps the base sample its budget is measured from.
      this.db.prepare(`DELETE FROM usage_samples WHERE session_id IN (${idle})`).run(cutoff);
      this.db.prepare(`DELETE FROM usage_samples WHERE session_id NOT IN (SELECT session_id FROM telemetry_sessions)
        AND session_id NOT IN (SELECT session_id FROM usage_samples WHERE recorded_at >= ?)`).run(cutoff);
      this.db.prepare(`DELETE FROM statusline_snapshots WHERE session_id IN (${idle}) OR at < ?`).run(cutoff, now - retentionDays * 86_400_000);
      this.db.prepare('DELETE FROM telemetry_sessions WHERE last_at < ?').run(cutoff);
      const big = this.db.prepare('SELECT session_id FROM telemetry_sessions WHERE events > ?').all(MAX_EVENTS_PER_SESSION) as Array<{ session_id: string }>;
      for (const { session_id: sid } of big) {
        events += Number(this.db
          .prepare(
            `DELETE FROM telemetry_events WHERE session_id = ? AND id <= (
               SELECT id FROM telemetry_events WHERE session_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`,
          )
          .run(sid, sid, MAX_EVENTS_PER_SESSION).changes);
      }
      return { sessions, events };
    });
  }

  /** `prune`, at most once per PRUNE_INTERVAL_MS. Returns null when it was not due. */
  pruneIfDue(retentionDays: number, now = Date.now()): { sessions: number; events: number } | null {
    const last = Number(getMeta(this.db, 'last_prune_at') ?? 0);
    if (Number.isFinite(last) && now - last >= 0 && now - last < PRUNE_INTERVAL_MS) return null;
    const r = this.prune(retentionDays, now);
    setMeta(this.db, 'last_prune_at', String(now));
    return r;
  }
}
