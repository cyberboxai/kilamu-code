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
/** Owned paths checked at most (the rest are not reported). */
export const MAX_CHECKED_PATHS = 500;
/** Most filter drivers switched off by `-c` (beyond this the check is skipped: the overrides would not fit). */
const MAX_FILTERS = 200;

/**
 * No network for these git calls: a partial clone would otherwise lazy-fetch a missing object,
 * running a transport (`core.sshCommand`, an `ext::` remote, a credential helper) the repository
 * configures. `GIT_ALLOW_PROTOCOL` overrides `protocol.*.allow` in config; `none` deliberately names
 * no protocol, so none is allowed (an empty value is easier to lose on the way).
 */
const offlineEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' });

/**
 * `-c` overrides that switch off every clean/process filter git knows of (repository, user or system
 * config), so `git status` cannot run a filter program a cloned or unpacked repository configured. An
 * empty command means "no filter"; `required=false` keeps git from failing instead. A filtered file
 * whose stat is stale may then show as changed: acceptable for an advisory note.
 * Null when the drivers cannot all be switched off reliably: a cut-off listing, a name containing `=`
 * (git splits `-c` at the first `=`), or too many drivers. The caller then skips the check.
 */
async function filterOverrides(root: string): Promise<string[] | null> {
  const r = await run(['git', ...SAFE_GIT, 'config', '--name-only', '--get-regexp', '^filter\\.'], { cwd: root, timeoutMs: 10_000, maxOutputBytes: 256 * 1024, env: offlineEnv() });
  if (r.exitCode === 1 && r.stdout.trim() === '') return []; // no filter configured
  if (r.exitCode !== 0 || r.truncated) return null;
  const names = new Set<string>();
  for (const key of r.stdout.split('\n')) {
    const m = /^filter\.(.+)\.[^.]+$/.exec(key.trim());
    if (m) names.add(m[1]!);
  }
  if (names.size > MAX_FILTERS || [...names].some((n) => n.includes('='))) return null;
  return [...names].flatMap((n) => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.process=`, '-c', `filter.${n}.required=false`]);
}

/**
 * Of `paths` (files or directories; "" or "." is the whole root), those with uncommitted changes:
 * modified, staged, deleted, moved (both ends; no rename detection) or untracked, relative to `root`
 * (also when `root` is a subdirectory of the repository). Paths are literal (no globs or pathspec
 * magic); submodules are not inspected; at most MAX_CHECKED_PATHS owned paths are checked. Empty
 * outside a git repository, when git fails, or when the repository's filters cannot all be switched off.
 *
 * Guards against repository config running a program: no hooks or fsmonitor (SAFE_GIT), every
 * clean/process filter switched off, no submodule recursion, no network (no lazy fetch in a partial
 * clone). It takes no optional locks, so it does not rewrite `.git/index`. This is defence in depth for
 * an advisory note, not a sandbox: `kilamu verify` runs the project's own commands anyway.
 */
export async function uncommittedPaths(root: string, paths: string[]): Promise<string[]> {
  const specs = [...new Set(paths.map((p) => (p === '' || p === './' ? '.' : p)))].slice(0, MAX_CHECKED_PATHS);
  if (specs.length === 0) return [];
  const base = ['git', '--literal-pathspecs', '--no-optional-locks', ...SAFE_GIT];
  const opts = { cwd: root, timeoutMs: 10_000, maxOutputBytes: 1024 * 1024, env: offlineEnv() };
  const prefix = await run([...base, 'rev-parse', '--show-prefix'], opts);
  if (prefix.exitCode !== 0) return [];
  const sub = prefix.stdout.trim(); // "" at the repository top, else "pkg/sub/"
  const filters = await filterOverrides(root);
  if (filters === null) return [];
  const owned = (path: string): boolean => specs.some((p) => p === '.' || path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));
  const out = new Set<string>();
  const add = (repoPath: string) => {
    if (sub !== '' && !repoPath.startsWith(sub)) return;
    const path = repoPath.slice(sub.length);
    if (owned(path)) out.add(path);
  };
  for (let k = 0; k < specs.length; k += PATHS_PER_CALL) {
    const r = await run([...base, ...filters, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all', '--no-renames', '--', ...specs.slice(k, k + PATHS_PER_CALL)], opts);
    if (r.exitCode !== 0) return [];
    const parts = r.stdout.split('\0');
    if (r.truncated) parts.pop(); // the last entry may be cut off
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i]!;
      if (entry.length < 4) continue;
      add(entry.slice(3));
      // A rename or copy (should --no-renames ever not apply) is followed by its source path.
      if (entry[0] === 'R' || entry[0] === 'C' || entry[1] === 'R' || entry[1] === 'C') add(parts[++i] ?? '');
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
