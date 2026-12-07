/**
 * `kilamu loop acquire|heartbeat|release|status`: one orchestrator loop per worktree (ADOPTION.md row A4,
 * src/adopted/loop-lock.ts). Off until `kilamu config set adopted.loopLock true`. The lock file lives in the
 * worktree's own data dir, so separate worktrees never contend. `acquire` exits 3 when another loop holds it.
 */
import { join } from 'node:path';
import { resolveSettings } from '../adopted/flags.ts';
import { acquire, heartbeat, isStale, readLock, release } from '../adopted/loop-lock.ts';
import { loadConfig } from '../core/config.ts';
import { KilamuError } from '../core/errors.ts';
import { projectPaths } from '../core/paths.ts';
import { isInitialized } from '../core/trust.ts';
import { flag, parseSub } from './args.ts';
import type { CommandResult } from './output.ts';

const USAGE = 'usage: kilamu loop acquire --owner <id> [--pid <n>] [--ttl-min <m>] | heartbeat --owner <id> | release --owner <id> [--force] | status';

export function cmdLoop(root: string, argv: string[]): CommandResult {
  const { sub, p } = parseSub(argv, { owner: { type: 'string' }, pid: { type: 'string' }, 'ttl-min': { type: 'string' }, force: { type: 'boolean' } });
  const paths = projectPaths(root);
  if (!isInitialized(paths)) throw new KilamuError('NOT_INITIALIZED', `Kilamu Code is not initialized for ${root}. Run \`kilamu init\`.`);
  if (!resolveSettings(loadConfig(paths).adopted).loopLock) {
    throw new KilamuError('USAGE', 'the loop lock is off; enable it with `kilamu config set adopted.loopLock true`');
  }
  const file = join(paths.stateDir, 'loop.lock');
  const owner = typeof p.values.owner === 'string' ? p.values.owner : '';
  const needOwner = () => {
    if (!owner) throw new KilamuError('USAGE', USAGE);
    return owner;
  };
  const num = (key: string, min: number, max: number): number | undefined => {
    const raw = p.values[key];
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new KilamuError('USAGE', `--${key} must be an integer ${min}..${max}`);
    return n;
  };
  try {
    switch (sub) {
      case 'acquire': {
        const ttl = num('ttl-min', 1, 24 * 60);
        const r = acquire(file, needOwner(), { pid: num('pid', 1, 2 ** 31 - 1) ?? null, ttlMs: ttl === undefined ? undefined : ttl * 60_000 });
        if (r.acquired) return { data: r, text: `loop lock ${r.reason === 'reentrant' ? 'renewed' : 'acquired'} by ${owner}${r.reason === 'stale_broken' ? ' (a stale lock was broken)' : ''}` };
        return { data: r, text: `loop lock is held by ${r.holder?.owner ?? 'an unreadable lock file'}${r.holder ? ` since ${r.holder.acquiredAt}` : ''}; one loop per worktree`, exitCode: 3 };
      }
      case 'heartbeat': {
        const info = heartbeat(file, needOwner());
        return { data: info, text: `loop lock heartbeat ${info.heartbeatAt}` };
      }
      case 'release': {
        const done = release(file, needOwner(), flag(p, 'force'));
        return { data: { released: done }, text: done ? 'loop lock released' : 'no loop lock to release' };
      }
      case 'status': {
        const info = readLock(file);
        const data = info ? { held: true, stale: isStale(info), ...info } : { held: false };
        return { data, text: info ? `held by ${info.owner} since ${info.acquiredAt}, heartbeat ${info.heartbeatAt}${isStale(info) ? ' (stale)' : ''}` : 'no loop lock' };
      }
      default:
        throw new KilamuError('USAGE', USAGE);
    }
  } catch (e) {
    if (e instanceof KilamuError) throw e;
    throw new KilamuError('USAGE', (e as Error).message);
  }
}
