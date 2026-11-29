import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { ReadTracker } from './dedup.ts';

/** Files above this size are recorded without a content hash (their re-reads then never count as unchanged). */
export const READ_HASH_MAX_BYTES = 5 * 1024 * 1024;

const str = (v: unknown): string | null => (typeof v === 'string' && v.length ? v : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * Record a PostToolUse `Read` payload for duplicate-read measurement (ADR-017). Record only.
 * Returns the recorded key, or null when the payload is not a trackable read: another tool, no
 * session, a relative path, or a file outside the project. A ranged read (`offset`/`limit`) is its
 * own key, so reading two parts of a file is not a duplicate.
 */
export function recordReadPayload(payload: Record<string, unknown>, root: string, tracker: ReadTracker): string | null {
  if (payload.tool_name !== 'Read') return null;
  const sid = str(payload.session_id);
  const input = (typeof payload.tool_input === 'object' && payload.tool_input !== null ? payload.tool_input : {}) as Record<string, unknown>;
  const file = str(input.file_path);
  if (!sid || !file || !isAbsolute(file)) return null;
  const rel = relative(root, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  const offset = count(input.offset);
  const limit = count(input.limit);
  const key = offset === null && limit === null ? rel : `${rel}#L${offset ?? 0}+${limit ?? 'end'}`;
  let sha: string | null = null;
  try {
    if (statSync(file).size <= READ_HASH_MAX_BYTES) sha = createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    // unreadable or vanished: recorded without a hash
  }
  tracker.recordRead(sid, key, sha);
  return key;
}
