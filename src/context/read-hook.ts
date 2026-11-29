import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { isSensitiveResolved, safeResolve } from '../core/paths.ts';
import type { ReadTracker } from './dedup.ts';

/** Files above this size are recorded without a content hash (their re-reads then never count as unchanged). */
export const READ_HASH_MAX_BYTES = 5 * 1024 * 1024;

const str = (v: unknown): string | null => (typeof v === 'string' && v.length ? v : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * sha256 of a regular file up to READ_HASH_MAX_BYTES, else null. Opened non-blocking and checked with
 * fstat on the same descriptor, so FIFOs, devices and sockets are never read (a FIFO or /dev/zero
 * reports size 0 and would otherwise block or stream forever).
 */
function hashRegularFile(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > READ_HASH_MAX_BYTES) return null;
    return createHash('sha256').update(readFileSync(fd)).digest('hex');
  } catch {
    return null; // unreadable or vanished: recorded without a hash
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Record a PostToolUse `Read` payload for duplicate-read measurement (ADR-017). Record only.
 * Returns the recorded key, or null when the payload is not a trackable read: another tool, no
 * session, a relative path, a file outside the project (lexically or through a symlink), or a
 * sensitive path (secrets are never recorded, not even as a hash). A ranged read is its own key;
 * Read offsets are 1-based, so offset 0 or 1 without a limit is the same key as a full read.
 */
export function recordReadPayload(payload: Record<string, unknown>, root: string, tracker: ReadTracker): string | null {
  if (payload.tool_name !== 'Read') return null;
  const sid = str(payload.session_id);
  const input = (typeof payload.tool_input === 'object' && payload.tool_input !== null ? payload.tool_input : {}) as Record<string, unknown>;
  const file = str(input.file_path);
  if (!sid || !file || !isAbsolute(file)) return null;
  const rel = relative(root, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  let abs: string;
  try {
    abs = safeResolve(root, rel); // rejects symlinks that resolve outside the project
  } catch {
    return null;
  }
  if (isSensitiveResolved(root, abs)) return null; // by name or by symlink target (notes.md → .env)
  const rawOffset = count(input.offset);
  const offset = rawOffset !== null && rawOffset <= 1 ? null : rawOffset;
  const limit = count(input.limit);
  const key = offset === null && limit === null ? rel : `${rel}#L${offset ?? 1}+${limit ?? 'end'}`;
  tracker.recordRead(sid, key, hashRegularFile(abs)); // the checked path, not the raw `a/../b` form
  return key;
}
