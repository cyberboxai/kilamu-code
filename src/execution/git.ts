import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../core/exec.ts';
import { sha256 } from '../core/ids.ts';
import { isInside } from '../core/paths.ts';

/** Small git helpers used for checkpoints, reconciliation and plan notes. */

/**
 * Neutralize repository-local config that can execute programs during
 * read-only commands (e.g. core.fsmonitor in a cloned/archived repo's .git/config).
 */
export const SAFE_GIT = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];

export async function gitHead(root: string): Promise<string | null> {
  const r = await run(['git', ...SAFE_GIT, 'rev-parse', 'HEAD'], { cwd: root, timeoutMs: 10_000, maxOutputBytes: 4096 });
  return r.exitCode === 0 ? r.stdout.trim() : null;
}

/** Owned paths checked per git call (keeps the command line well under the Windows limit). */
const PATHS_PER_CALL = 100;
const isMove = (c: string): boolean => c === 'R' || c === 'C';

/**
 * `-c` overrides that switch off every clean/process filter git knows of (repository, user or system
 * config), so `git status` cannot run a program a cloned or unpacked repository configured. An empty
 * command means "no filter"; `required=false` keeps git from failing instead. A filtered file whose
 * stat is stale may then show as changed: acceptable for an advisory note.
 */
async function filterOverrides(root: string): Promise<string[]> {
  const r = await run(['git', ...SAFE_GIT, 'config', '--name-only', '--get-regexp', '^filter\\.'], { cwd: root, timeoutMs: 10_000, maxOutputBytes: 64 * 1024 });
  if (r.exitCode !== 0) return [];
  const names = new Set<string>();
  for (const key of r.stdout.split('\n')) {
    const m = /^filter\.(.+)\.[^.]+$/.exec(key.trim());
    if (m) names.add(m[1]!);
  }
  return [...names].flatMap((n) => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.process=`, '-c', `filter.${n}.required=false`]);
}

/**
 * Of `paths` (files or directories; "" or "." is the whole root), those with uncommitted changes:
 * modified, staged, deleted, renamed (both ends) or untracked, relative to `root` (also when `root` is a subdirectory of the
 * repository). Paths are literal (no globs or pathspec magic). Empty outside a git repository or when
 * git fails. Does not change the work tree; it runs no hooks, fsmonitor or filters, and takes no
 * optional locks, so it does not rewrite `.git/index` either.
 */
export async function uncommittedPaths(root: string, paths: string[]): Promise<string[]> {
  const specs = [...new Set(paths.map((p) => (p === '' || p === './' ? '.' : p)))].slice(0, 500);
  if (specs.length === 0) return [];
  const base = ['git', '--literal-pathspecs', '--no-optional-locks', ...SAFE_GIT];
  const opts = { cwd: root, timeoutMs: 10_000, maxOutputBytes: 1024 * 1024 };
  const prefix = await run([...base, 'rev-parse', '--show-prefix'], opts);
  if (prefix.exitCode !== 0) return [];
  const sub = prefix.stdout.trim(); // "" at the repository top, else "pkg/sub/"
  const filters = await filterOverrides(root);
  const owned = (path: string): boolean => specs.some((p) => p === '.' || path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));
  const out = new Set<string>();
  const add = (repoPath: string) => {
    if (sub !== '' && !repoPath.startsWith(sub)) return;
    const path = repoPath.slice(sub.length);
    if (owned(path)) out.add(path);
  };
  for (let k = 0; k < specs.length; k += PATHS_PER_CALL) {
    const r = await run([...base, ...filters, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...specs.slice(k, k + PATHS_PER_CALL)], opts);
    if (r.exitCode !== 0) return [];
    const parts = r.stdout.split('\0');
    if (r.truncated) parts.pop(); // the last entry may be cut off
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i]!;
      if (entry.length < 4) continue;
      add(entry.slice(3));
      // A rename or copy, in either column, is followed by its source path: changed too when owned.
      if (isMove(entry[0]!) || isMove(entry[1]!)) add(parts[++i] ?? '');
    }
  }
  return [...out].sort();
}

/** sha256 per owned path (files only; directory entries ending in "/" are expanded lazily by callers). */
export function hashFiles(root: string, files: string[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const f of files) {
    if (f.endsWith('/')) continue;
    const abs = join(root, f);
    if (!isInside(root, abs)) continue;
    try {
      out[f] = existsSync(abs) && statSync(abs).isFile() ? sha256(readFileSync(abs)) : null;
    } catch {
      out[f] = null;
    }
  }
  return out;
}

/** Owned files whose content differs from the checkpoint snapshot. */
export function changedSince(root: string, snapshot: Record<string, string | null>): string[] {
  const now = hashFiles(root, Object.keys(snapshot));
  return Object.keys(snapshot).filter((f) => now[f] !== snapshot[f]).sort();
}
