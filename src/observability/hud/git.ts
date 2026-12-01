import { spawnSync } from 'node:child_process';
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync } from 'node:fs';
import { isInside } from '../../core/paths.ts';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { writeFileAtomic } from '../../core/fsx.ts';
import { sha256 } from '../../core/ids.ts';
import { text } from './native.ts';

/**
 * Git facts for the HUD from ONE cheap command, cached per directory so most statusline refreshes run
 * no git process at all (directive §13): `git status --porcelain=v2 --branch --show-stash
 * --untracked-files=normal` reports the branch, ahead/behind of the upstream, the stash count and every
 * changed path together. `normal` lists a new directory as one entry instead of walking into it.
 * `--no-optional-locks` keeps the probe from taking the index lock that the user's own git commands need.
 */

export interface GitInfo {
  branch: string | null;
  /** HEAD is detached (branch then holds the short commit). */
  detached: boolean;
  /** Changed tracked paths (staged, modified or conflicted, each path once); null when not measured. */
  changed: number | null;
  ahead: number | null;
  behind: number | null;
  /** Paths with staged changes (index differs from HEAD); null when not measured. */
  staged: number | null;
  /** Paths modified in the working tree but not staged; null when not measured. */
  modified: number | null;
  /** Untracked entries (a new directory counts once); null when not measured. */
  untracked: number | null;
  /** Paths with merge conflicts; null when not measured. */
  conflicts: number | null;
  /** Stash entries; null when not measured. */
  stashes: number | null;
}

/** GitInfo for a repository whose state was not measured (only the branch is known). */
function branchOnly(branch: string | null, detached: boolean): GitInfo {
  return { branch, detached, changed: null, ahead: null, behind: null, staged: null, modified: null, untracked: null, conflicts: null, stashes: null };
}

/** Bump when GitInfo changes shape, so cache entries written by an older version are probed again. */
const CACHE_VERSION = 2;

export interface GitProbeOptions {
  /** Cache lifetime; 0 disables the cache. */
  ttlMs: number;
  cacheDir: string;
  nowMs?: number;
  timeoutMs?: number;
}

interface CacheEntry {
  v: number;
  dir: string;
  at: number;
  info: GitInfo | null;
}

/**
 * Parse `git status --porcelain=v2 --branch --show-stash` output. Null when it carries no branch header.
 * In `1 XY …` / `2 XY …` lines X is the index (staged) status and Y the working tree status, `.` meaning
 * unchanged, so a path staged and then edited again counts as both staged and modified. `u` lines are
 * conflicts, `?` lines untracked entries. git prints `# stash N` only when N > 0.
 */
export function parsePorcelainV2(out: string): GitInfo | null {
  let oid: string | null = null;
  let head: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  let changed = 0;
  let staged = 0;
  let modified = 0;
  let untracked = 0;
  let conflicts = 0;
  let stashes = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.oid ')) oid = line.slice(13).trim();
    else if (line.startsWith('# branch.head ')) head = line.slice(14).trim();
    else if (line.startsWith('# branch.ab ')) {
      const m = /^\+(\d+) -(\d+)$/.exec(line.slice(12).trim());
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line.startsWith('# stash ')) {
      const n = Number(line.slice(8).trim());
      if (Number.isInteger(n) && n >= 0) stashes = n;
    } else if (/^[12] [^ ]{2} /.test(line)) {
      changed++;
      if (line[2] !== '.') staged++;
      if (line[3] !== '.') modified++;
    } else if (line.startsWith('u ')) {
      changed++;
      conflicts++;
    } else if (line.startsWith('? ')) untracked++;
  }
  if (head === null) return null;
  const detached = head === '(detached)';
  const branch = detached ? (oid && oid !== '(initial)' ? oid.slice(0, 7) : null) : text(head, 120);
  return { branch, detached, changed, ahead, behind, staged, modified, untracked, conflicts, stashes };
}

function cacheFile(cacheDir: string, dir: string): string {
  return join(cacheDir, `git-${sha256(dir).slice(0, 20)}.json`);
}

function readCache(file: string, dir: string, now: number, ttlMs: number): CacheEntry | null {
  try {
    const e = JSON.parse(readFileSync(file, 'utf8')) as CacheEntry;
    if (e.v === CACHE_VERSION && e.dir === dir && typeof e.at === 'number' && now - e.at >= 0 && now - e.at < ttlMs) return e;
  } catch {
    // missing or unreadable: probe again
  }
  return null;
}

/** Run the probe (no cache). Null outside a repository, without git, or on timeout. */
export function probeGit(dir: string, timeoutMs = 1_500): GitInfo | null {
  const r = spawnSync('git', ['-c', 'core.fsmonitor=false', '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--show-stash', '--untracked-files=normal'], {
    cwd: dir, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  return parsePorcelainV2(r.stdout);
}

/** First `max` bytes of a regular file as text, or null (never follows into FIFOs or devices). */
function readSmall(file: string, max = 1024): string | null {
  try {
    if (!statSync(file).isFile()) return null;
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(max);
      const n = readSync(fd, buf, 0, max, 0);
      return buf.subarray(0, n).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * The branch from `.git/HEAD`, without running git (for projects Kilamu does not trust: `git status`
 * would honour the repository's own config). Follows a worktree's `gitdir:` pointer. File counts, stashes
 * and ahead/behind are not known this way (null).
 */
export function readHeadBranch(start: string): GitInfo | null {
  const found = findGitDir(start);
  if (!found) return null;
  const head = (readSmall(join(found.gitDir, 'HEAD')) ?? '').trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  if (ref) return branchOnly(text(ref[1], 120), false);
  if (/^[0-9a-f]{40,64}$/.test(head)) return branchOnly(head.slice(0, 7), true);
  return null;
}

/** The nearest `.git` (directory, or a worktree's `gitdir:` file) at or above `start`: the repository's top level and git dir. */
export function findGitDir(start: string): { top: string; gitDir: string } | null {
  let dir = resolve(start);
  for (let i = 0; i < 64; i++) {
    const dotGit = join(dir, '.git');
    let gitDir: string | null = null;
    try {
      const st = lstatSync(dotGit);
      if (st.isDirectory()) gitDir = dotGit;
      else if (st.isFile()) {
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(readSmall(dotGit) ?? '');
        if (m) gitDir = isAbsolute(m[1]!) ? m[1]! : resolve(dir, m[1]!);
      }
    } catch {
      // no .git here
    }
    if (gitDir) return { top: dir, gitDir };
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/**
 * May `git status` run in `dir` on behalf of the trusted project `root`? Only when `dir` is inside the
 * project and the repository it belongs to is the project's own (its top level is the project root or
 * above it): a nested repository (vendored, unpacked from an archive) or a directory outside the project
 * brings its own git config, whose filter drivers `git status` would run.
 */
export function gitProbeAllowed(dir: string, root: string): boolean {
  try {
    const d = realpathSync(dir);
    const r = realpathSync(root);
    if (!isInside(r, d)) return false;
    const found = findGitDir(d);
    return found !== null && isInside(found.top, r);
  } catch {
    return false;
  }
}

/** Delete cache entries untouched for a day, at most once a day (one entry per directory ever probed). */
function sweepCache(cacheDir: string, now: number): void {
  const marker = join(cacheDir, '.swept');
  try {
    if (now - statSync(marker).mtimeMs < 86_400_000) return;
  } catch {
    // never swept
  }
  try {
    for (const f of readdirSync(cacheDir)) {
      if (!/^git-[0-9a-f]{20}\.json$/.test(f)) continue;
      const file = join(cacheDir, f);
      if (now - statSync(file).mtimeMs > 86_400_000) rmSync(file, { force: true });
    }
    writeFileAtomic(marker, String(now), { refuseSymlinkTarget: true });
  } catch {
    // best effort
  }
}

/**
 * Cached git facts for `dir`. Never throws. When the probe fails inside a repository (a timeout in a very
 * large tree, an oversized listing), the branch is still read from `.git/HEAD`, with every count unknown,
 * instead of looking like "not a repository". That result is cached too, so a slow tree costs at most one
 * probe per TTL.
 */
export function gitInfo(dir: string, opts: GitProbeOptions): GitInfo | null {
  const now = opts.nowMs ?? Date.now();
  const file = cacheFile(opts.cacheDir, dir);
  if (opts.ttlMs > 0) {
    const hit = readCache(file, dir, now, opts.ttlMs);
    if (hit) return hit.info;
  }
  const info = probeGit(dir, opts.timeoutMs) ?? readHeadBranch(dir);
  if (opts.ttlMs > 0) {
    try {
      mkdirSync(opts.cacheDir, { recursive: true, mode: 0o700 });
      writeFileAtomic(file, JSON.stringify({ v: CACHE_VERSION, dir, at: now, info } satisfies CacheEntry), { refuseSymlinkTarget: true });
      sweepCache(opts.cacheDir, now);
    } catch {
      // a read-only or unsafe cache dir only costs a probe per refresh
    }
  }
  return info;
}
