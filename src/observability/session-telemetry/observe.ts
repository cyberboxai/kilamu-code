import type { KilamuConfig } from '../../core/config.ts';
import type { Logger } from '../../core/log.ts';
import type { ProjectPaths } from '../../core/paths.ts';
import { collectFromPayload, hookExecution } from './collector.ts';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isCorruption, quarantine } from '../../persistence/db.ts';
import { isBusy, openTelemetryDb, WRITER_BUSY_TIMEOUT_MS } from './db.ts';
import { KILAMU_HOOK_IDS, TelemetryStore } from './store.ts';

/**
 * Kilamu hooks that can actually run under this config: the read-tracking and output-compression gates
 * are opt-in, and the telemetry recorder exits when telemetry is off.
 */
export function activeHookIds(config: KilamuConfig): string[] {
  return KILAMU_HOOK_IDS.filter((id) =>
    // The PreToolUse guard, the pre-flight scan and the opt-in adopted PreToolUse checks
    // (hooks/adopted-pretool.sh) do not record their executions (they run before every guarded call and must stay fast).
    id === 'guard' || id === 'preflight' || id === 'adopted-pretool' ? false
      : id === 'track-read' ? config.context.trackReads
      : id === 'post-tool-use' ? config.context.compressToolOutput
        : id.startsWith('telemetry:') ? config.telemetry.enabled : true);
}

/** Restrict a snapshot's hook counts to the hooks the current config enables, so `HOOK:x/N` never reads x > N. */
export function scopeHooksToConfig(hooks: { unique: number; registered: number; ids: string[] }, config: KilamuConfig): void {
  const active = new Set(activeHookIds(config));
  hooks.registered = active.size;
  hooks.unique = hooks.ids.filter((id) => active.has(id)).length;
}

/** What recording needs; a `Runtime` satisfies it. Trust must already be established. */
export interface TelemetryContext {
  paths: ProjectPaths;
  config: KilamuConfig;
  log: Logger;
}

export interface ObserveOptions {
  /** Also record the platform event the payload describes (tool call, subagent, session start, ...). */
  platform?: boolean;
  /** Event name to assume when the payload lacks `hook_event_name`. */
  fallbackEvent?: string;
  /** Apply the retention policy if due (at most once a day; requested at session start). */
  prune?: boolean;
  /**
   * The caller is an async hook nothing waits on: wait up to WRITER_BUSY_TIMEOUT_MS per lock and retry.
   * Synchronous hooks (session start, the TaskCompleted gate) make one attempt with a 2 s lock wait per
   * step (open, the event batch, and the daily prune), so telemetry adds at most a few seconds in the
   * worst case and nothing when the database is free.
   */
  background?: boolean;
}

/**
 * Record a Kilamu hook execution, and optionally the platform event behind it, into session telemetry.
 * Never throws: telemetry must not change what a hook does. No-op when `telemetry.enabled` is false.
 */
export function observeHook(ctx: TelemetryContext, hookId: string, payload: Record<string, unknown>, ok: boolean, durationMs: number | null, opts: ObserveOptions = {}): void {
  try {
    if (!ctx.config.telemetry.enabled || !KILAMU_HOOK_IDS.includes(hookId)) return;
    const sid = typeof payload.session_id === 'string' ? payload.session_id : '';
    // Built once, so a retry re-sends the same dedup keys: an attempt that failed after committing
    // cannot be counted twice.
    const events = opts.platform ? collectFromPayload(payload, opts.fallbackEvent) : [];
    const ev = hookExecution(sid, hookId, ok, durationMs === null ? null : Math.round(durationMs));
    if (ev) events.push(ev);
    const maxAttempts = opts.background ? 3 : 1;
    let recovered = false;
    for (let attempt = 1; ; attempt++) {
      let db: ReturnType<typeof openTelemetryDb> | null = null;
      const inodeBefore = inode(ctx.paths.telemetryDbFile);
      try {
        db = openTelemetryDb(ctx.paths, { busyTimeoutMs: opts.background ? WRITER_BUSY_TIMEOUT_MS : 2_000 });
        const store = new TelemetryStore(db);
        store.recordAll(events);
        if (opts.prune) store.pruneIfDue(ctx.config.telemetry.retentionDays);
        return;
      } catch (e) {
        db?.close();
        db = null;
        // Corruption can surface on open, in the migration check or only when a write reaches a damaged
        // page. Telemetry is expendable (synchronous = OFF): move the file aside once and start fresh.
        if (!recovered && isCorruption(e)) {
          recovered = true;
          // Several hooks usually run at once: quarantine only if the file is still the one that failed,
          // never a fresh database another process already recreated (then just retry on it).
          const file = ctx.paths.telemetryDbFile;
          if (inodeBefore !== null && inode(file) === inodeBefore) {
            try {
              ctx.log.warn('telemetry.recovered', { quarantined: quarantine(file) });
              dropOldQuarantines(file, 3);
            } catch (moveErr) {
              if ((moveErr as NodeJS.ErrnoException).code !== 'ENOENT') throw moveErr; // already moved by another process
            }
          }
          continue;
        }
        if (attempt < maxAttempts && isBusy(e)) continue;
        ctx.log.error('telemetry.failed', { hook: hookId, attempt, error: (e as Error).message.slice(0, 300) });
        return;
      } finally {
        db?.close();
      }
    }
  } catch (e) {
    try {
      ctx.log.error('telemetry.failed', { hook: hookId, error: (e as Error).message.slice(0, 300) });
    } catch {
      // logging must not throw either
    }
  }
}

function inode(file: string): number | null {
  try {
    return statSync(file).ino;
  } catch {
    return null;
  }
}

/** Keep only the newest `keep` quarantined copies of the telemetry database (it is expendable). */
function dropOldQuarantines(file: string, keep: number): void {
  const dir = dirname(file);
  const prefix = `${basename(file)}.corrupt-`;
  const stamps = [...new Set(readdirSync(dir).filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length).replace(/-(wal|shm)$/, '')))]
    .sort((a, b) => Number(b) - Number(a));
  for (const stamp of stamps.slice(keep)) {
    for (const ext of ['', '-wal', '-shm']) rmSync(join(dir, `${prefix}${stamp}${ext}`), { force: true });
  }
}
