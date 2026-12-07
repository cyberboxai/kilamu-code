/*
 * Third-party provenance (THIRD_PARTY_NOTICES.md):
 *   Source: oh-my-claudecode, https://github.com/yeachan-heo/oh-my-claudecode, src/tools/python-repl/session-lock.ts
 *   Commit: a1ae209c28689111e35f71886a04f4ebf61d3188
 *   Copyright (c) 2025 Yeachan Heo. MIT licence.
 *   Modifications: synchronous; one lock per worktree for an orchestrator loop instead of per REPL session;
 *   liveness via process.kill(pid, 0) and /proc/<pid>/stat only (the source's ps and powershell subprocesses
 *   are dropped); owner token with re-entrant acquire, heartbeat TTL and owner-checked release added because
 *   Kilamu's CLI processes are short lived; stale locks are broken by an atomic rename with a check that the
 *   renamed file is the one judged stale; no queueing or timeout loop.
 *
 * Kept from the source: exclusive creation (O_CREAT|O_EXCL, O_NOFOLLOW where available), verify after
 * write, and the stale rule (never break a lock younger than 60 s; a lock from another host needs 5 min;
 * otherwise the recorded process must be gone, with PID reuse detected by its start time).
 */
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';

export const STALE_LOCK_AGE_MS = 60_000;
export const REMOTE_LOCK_STALE_AGE_MS = 300_000;
export const DEFAULT_TTL_MS = 30 * 60_000;

export interface LockInfo {
  lockId: string;
  owner: string;
  pid: number | null;
  processStartTime: number | null;
  hostname: string;
  acquiredAt: string;
  heartbeatAt: string;
  ttlMs: number;
}

export interface LockOptions {
  pid?: number | null;
  ttlMs?: number;
  now?: number;
}

export type AcquireResult =
  | { acquired: true; reason: 'success' | 'reentrant' | 'stale_broken'; info: LockInfo }
  | { acquired: false; reason: 'held_by_other'; holder: LockInfo | null };

const OWNER = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Linux: field 22 of /proc/<pid>/stat (start time in clock ticks). Undefined elsewhere or when unreadable. */
export function processStartTime(pid: number): number | undefined {
  if (process.platform !== 'linux') return undefined;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const v = Number(fields[19]);
    return Number.isFinite(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function isProcessAlive(pid: number, recordedStartTime?: number | null): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false; // EPERM: exists, owned by someone else
  }
  if (process.platform === 'linux' && recordedStartTime != null) {
    const current = processStartTime(pid);
    if (current === undefined || current !== recordedStartTime) return false; // gone, or the PID was reused
  }
  return true;
}

export function readLock(path: string): LockInfo | null {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as LockInfo;
    return typeof v?.lockId === 'string' && typeof v.owner === 'string' ? v : null;
  } catch {
    return null;
  }
}

export function isStale(info: LockInfo, now = Date.now()): boolean {
  const age = now - Date.parse(info.acquiredAt);
  const idle = now - Date.parse(info.heartbeatAt);
  if (!(age >= STALE_LOCK_AGE_MS)) return false;
  if (info.hostname !== hostname()) return idle > Math.max(REMOTE_LOCK_STALE_AGE_MS, info.ttlMs);
  if (idle > info.ttlMs) return true;
  return info.pid != null && !isProcessAlive(info.pid, info.processStartTime);
}

/** Create the lock file only if none exists (O_EXCL); then confirm the file holds our lockId. */
export function createExclusive(path: string, info: LockInfo): boolean {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const nofollow = (constants as Record<string, number>).O_NOFOLLOW ?? 0;
  let fd: number;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | nofollow, 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  try {
    writeSync(fd, JSON.stringify(info, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return readLock(path)?.lockId === info.lockId;
}

/** Move a lock judged stale out of the way; if another acquirer replaced it meanwhile, put theirs back. */
function breakStale(path: string, judged: LockInfo): void {
  const tomb = `${path}.stale-${randomUUID()}`;
  try {
    renameSync(path, tomb);
  } catch {
    return; // someone else moved it first
  }
  if (readLock(tomb)?.lockId !== judged.lockId) {
    try {
      linkSync(tomb, path); // restore the fresh lock we moved by mistake; EEXIST means a newer one exists
    } catch {
      // keep whatever lock is there now
    }
  }
  try {
    unlinkSync(tomb);
  } catch {
    // best effort
  }
}

export function acquire(path: string, owner: string, opts: LockOptions = {}): AcquireResult {
  if (!OWNER.test(owner)) throw new Error('loop lock owner must be 1..128 of A-Z a-z 0-9 _ . : -');
  const now = opts.now ?? Date.now();
  const existing = readLock(path);
  if (existing && existing.owner === owner && existing.hostname === hostname()) {
    const info = { ...existing, heartbeatAt: new Date(now).toISOString() };
    writeFileSync(path, JSON.stringify(info, null, 2), { mode: 0o600 });
    return { acquired: true, reason: 'reentrant', info };
  }
  let broke = false;
  if (existing) {
    if (!isStale(existing, now)) return { acquired: false, reason: 'held_by_other', holder: existing };
    breakStale(path, existing);
    broke = true;
  } else {
    try {
      // Present but unreadable (partial write, corruption): treat as held until it is old enough to be stale.
      if (now - statSync(path).mtimeMs < STALE_LOCK_AGE_MS) return { acquired: false, reason: 'held_by_other', holder: null };
      unlinkSync(path);
      broke = true;
    } catch {
      // no lock file
    }
  }
  const pid = opts.pid ?? null;
  const at = new Date(now).toISOString();
  const info: LockInfo = {
    lockId: randomUUID(), owner, pid, processStartTime: pid == null ? null : processStartTime(pid) ?? null,
    hostname: hostname(), acquiredAt: at, heartbeatAt: at, ttlMs: opts.ttlMs ?? DEFAULT_TTL_MS,
  };
  if (!createExclusive(path, info)) return { acquired: false, reason: 'held_by_other', holder: readLock(path) };
  return { acquired: true, reason: broke ? 'stale_broken' : 'success', info };
}

export function heartbeat(path: string, owner: string, now = Date.now()): LockInfo {
  const info = readLock(path);
  if (!info || info.owner !== owner) throw new Error(`loop lock is not held by ${owner}`);
  const next = { ...info, heartbeatAt: new Date(now).toISOString() };
  writeFileSync(path, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

/** Release only your own lock; `force` is for a human clearing a lock they know is abandoned. */
export function release(path: string, owner: string, force = false): boolean {
  const info = readLock(path);
  if (!info) return false;
  if (info.owner !== owner && !force) throw new Error(`loop lock is held by ${info.owner}, not ${owner}`);
  unlinkSync(path);
  return true;
}
