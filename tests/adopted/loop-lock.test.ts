import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquire, createExclusive, heartbeat, isStale, processStartTime, readLock, release, STALE_LOCK_AGE_MS, type LockInfo } from '../../src/adopted/loop-lock.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const MIN = 60_000;
let dir: string;
let lock: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kilamu-loop-'));
  lock = join(dir, 'state', 'loop.lock');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const deadPid = (): number => {
  const r = spawnSync(process.execPath, ['-e', '0']);
  return r.pid!;
};

describe('A4 loop lock (adapted from OMC session-lock.ts)', () => {
  it('one owner at a time; the same owner re-enters and renews', () => {
    expect(acquire(lock, 'loop-a').reason).toBe('success');
    const other = acquire(lock, 'loop-b');
    expect(other.acquired).toBe(false);
    expect(other.acquired ? null : other.holder?.owner).toBe('loop-a');
    expect(acquire(lock, 'loop-a').reason).toBe('reentrant');
  });

  it('never breaks a lock younger than 60 s, even when its process is gone', () => {
    const t0 = Date.now();
    acquire(lock, 'loop-a', { pid: deadPid(), now: t0 });
    expect(acquire(lock, 'loop-b', { now: t0 + STALE_LOCK_AGE_MS - 1 }).acquired).toBe(false);
    expect(acquire(lock, 'loop-b', { now: t0 + STALE_LOCK_AGE_MS + 1 }).reason).toBe('stale_broken');
    expect(readLock(lock)?.owner).toBe('loop-b');
  });

  it('keeps a lock whose process is alive and whose heartbeat is fresh', () => {
    const t0 = Date.now() - 10 * MIN;
    acquire(lock, 'loop-a', { pid: process.pid, now: t0 });
    heartbeat(lock, 'loop-a');
    expect(acquire(lock, 'loop-b').acquired).toBe(false);
  });

  it('breaks a lock whose owner stopped sending heartbeats for longer than its TTL', () => {
    const t0 = Date.now() - 31 * MIN;
    acquire(lock, 'loop-a', { now: t0 });
    expect(isStale(readLock(lock)!)).toBe(true);
    expect(acquire(lock, 'loop-b').reason).toBe('stale_broken');
  });

  it.skipIf(process.platform !== 'linux')('detects PID reuse through the recorded start time', () => {
    const t0 = Date.now() - 2 * MIN;
    acquire(lock, 'loop-a', { pid: process.pid, now: t0 });
    const info = readLock(lock)!;
    expect(info.processStartTime).toBe(processStartTime(process.pid));
    writeFileSync(lock, JSON.stringify({ ...info, processStartTime: info.processStartTime! + 1 }));
    expect(isStale(readLock(lock)!)).toBe(true);
  });

  it('a lock from another host needs 5 minutes of silence', () => {
    const now = Date.now();
    const base: LockInfo = { lockId: 'x', owner: 'remote', pid: 1, processStartTime: null, hostname: `${hostname()}-other`, acquiredAt: new Date(now - 10 * MIN).toISOString(), heartbeatAt: new Date(now - 4 * MIN).toISOString(), ttlMs: MIN };
    expect(isStale(base, now)).toBe(false);
    expect(isStale({ ...base, heartbeatAt: new Date(now - 6 * MIN).toISOString() }, now)).toBe(true);
  });

  it('an unreadable lock file counts as held until it is old enough', () => {
    acquire(lock, 'seed');
    writeFileSync(lock, '{partial');
    expect(acquire(lock, 'loop-b').acquired).toBe(false);
    const old = (Date.now() - 2 * MIN) / 1000;
    utimesSync(lock, old, old);
    expect(acquire(lock, 'loop-b').reason).toBe('stale_broken');
  });

  it('release and heartbeat are owner checked; force is explicit', () => {
    acquire(lock, 'loop-a');
    expect(() => heartbeat(lock, 'loop-b')).toThrow(/not held by loop-b/);
    expect(() => release(lock, 'loop-b')).toThrow(/held by loop-a/);
    expect(release(lock, 'loop-b', true)).toBe(true);
    expect(existsSync(lock)).toBe(false);
    expect(release(lock, 'loop-a')).toBe(false);
  });

  it('creation is exclusive: a second create on an existing lock fails and leaves the first intact', () => {
    const at = new Date().toISOString();
    const info = (lockId: string): LockInfo => ({ lockId, owner: lockId, pid: null, processStartTime: null, hostname: hostname(), acquiredAt: at, heartbeatAt: at, ttlMs: MIN });
    expect(createExclusive(lock, info('first'))).toBe(true);
    expect(createExclusive(lock, info('second'))).toBe(false);
    expect(readLock(lock)?.lockId).toBe('first');
  });

  it('rejects owner ids that are not plain tokens', () => {
    expect(() => acquire(lock, '../x')).toThrow(/owner/);
  });

  it('eight processes racing from a shared start barrier: exactly one wins each of 40 locks', async () => {
    const mod = join(ROOT, 'src', 'adopted', 'loop-lock.ts');
    const files = Array.from({ length: 40 }, (_, i) => join(dir, 'race', `l${i}.lock`));
    const startAt = Date.now() + 1500; // every process spins until this instant, so the acquires really overlap
    // A file URL, not a path: `C:\\...` is not a valid import specifier on Windows.
    const script = `const { acquire } = await import(${JSON.stringify(pathToFileURL(mod).href)});
      const files = ${JSON.stringify(files)};
      while (Date.now() < ${startAt}) {}
      process.stdout.write(files.map((f) => (acquire(f, 'racer-' + process.argv[1]).acquired ? '1' : '0')).join(''));`;
    const run = (i: number) => new Promise<string>((res) => {
      const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script, String(i)]);
      let out = '';
      c.stdout.on('data', (d: Buffer) => (out += d.toString()));
      c.on('close', () => res(out.trim()));
    });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => run(i)));
    expect(results.every((r) => r.length === files.length)).toBe(true);
    const winners = files.map((_, f) => results.filter((r) => r[f] === '1').length);
    expect(winners).toEqual(files.map(() => 1));
  });
});

describe.skipIf(process.platform === 'win32')('A4 kilamu loop (real CLI)', () => {
  const BIN = join(ROOT, 'bin', 'kilamu');
  const kilamu = (...args: string[]) => spawnSync(BIN, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, KILAMU_PROJECT_DIR: dir, CLAUDE_PROJECT_DIR: dir, KILAMU_DATA_DIR: '' } });

  it('is off by default, then allows one loop per worktree', () => {
    expect(kilamu('init').status).toBe(0);
    const off = kilamu('loop', 'status');
    expect(off.status).not.toBe(0);
    expect(off.stderr).toMatch(/loop lock is off/);
    expect(kilamu('config', 'set', 'adopted.loopLock', 'true').status).toBe(0);
    expect(kilamu('loop', 'acquire', '--owner', 'ex_a').stdout).toMatch(/acquired by ex_a/);
    const second = kilamu('loop', 'acquire', '--owner', 'ex_b');
    expect([second.status, second.stdout.trim()]).toEqual([3, expect.stringMatching(/held by ex_a/)]);
    expect(kilamu('loop', 'status').stdout).toMatch(/held by ex_a/);
    expect(kilamu('loop', 'release', '--owner', 'ex_a').stdout).toMatch(/released/);
    expect(kilamu('loop', 'acquire', '--owner', 'ex_b').status).toBe(0);
  });
});
