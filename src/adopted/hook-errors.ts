/**
 * Fail-open error log for the adopted hooks: a crashing check never blocks the session, it leaves one
 * line in <data dir>/state/logs/hook-errors.log instead. Best effort, size capped, never throws.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 256 * 1024;

export function hookErrorLog(stateDir: string): string {
  return join(stateDir, 'logs', 'hook-errors.log');
}

export function logHookError(stateDir: string, hook: string, err: unknown): void {
  try {
    const file = hookErrorLog(stateDir);
    mkdirSync(join(stateDir, 'logs'), { recursive: true, mode: 0o700 });
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
    } catch {
      // no log yet
    }
    const msg = (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).replace(/[^\x20-\x7E]/g, '?').slice(0, 300);
    appendFileSync(file, `${new Date().toISOString()} ${hook} ${msg}\n`, { mode: 0o600 });
  } catch {
    // logging must never break a session either
  }
}
