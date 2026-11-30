import type { ProjectPaths } from '../../core/paths.ts';
import { openDb, type Db } from '../../persistence/db.ts';
import { TELEMETRY_MIGRATIONS } from '../../persistence/migrations.ts';

/**
 * Open the session telemetry database (`.kilamu/state/telemetry.db`). It is written by a hook process
 * on every tool call, so it runs with `synchronous = OFF`: each fsync cost 30-700 ms on the
 * development machine (measured 2026-11-30), four per process. The data is expendable: an OS crash or
 * power loss may corrupt it, and the next writer that hits the damage (observe.ts) moves the file aside
 * and starts a fresh one. Durable
 * execution state never lives here. Callers must have checked trust (`isInitialized`) first.
 */
export function openTelemetryDb(paths: ProjectPaths, opts: { busyTimeoutMs?: number } = {}): Db {
  return openDb(paths.telemetryDbFile, { migrations: TELEMETRY_MIGRATIONS, synchronous: 'OFF', busyTimeoutMs: opts.busyTimeoutMs ?? 5000 }).db;
}

/**
 * Background (async hook) writers wait this long per lock: nothing waits on them. Three attempts must
 * fit in the hook's 30 s timeout (hooks/hooks.json).
 */
export const WRITER_BUSY_TIMEOUT_MS = 8_000;

/** SQLITE_BUSY / SQLITE_LOCKED, which a later attempt can succeed past. */
export function isBusy(e: unknown): boolean {
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test((e as Error)?.message ?? '');
}
