import { KilamuError } from '../core/errors.ts';
import { run } from '../core/exec.ts';
import { SAFE_GIT } from './git.ts';

/**
 * Integration of parallel writers that worked on their own branches or git worktrees (practice 6).
 * The lead merges each branch into the current branch with `--no-ff`. A branch that conflicts is
 * aborted and reported with its conflicting files; nothing is ever resolved by overwriting one side.
 */
export interface MergeOutcome {
  branch: string;
  status: 'merged' | 'conflict' | 'error';
  conflicts: string[];
  detail: string;
}

const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
const git = (root: string, args: string[]) => run(['git', ...SAFE_GIT, ...args], { cwd: root, timeoutMs: 60_000, maxOutputBytes: 256 * 1024 });

export async function mergeWriterBranches(root: string, branches: string[]): Promise<MergeOutcome[]> {
  if (branches.length === 0) throw new KilamuError('USAGE', 'name at least one branch to merge');
  for (const b of branches) if (!BRANCH.test(b)) throw new KilamuError('USAGE', `not a safe branch name: ${b}`);
  const status = await git(root, ['status', '--porcelain', '--untracked-files=no']);
  if (status.exitCode !== 0) throw new KilamuError('GIT', `git status failed: ${status.stderr.trim()}`);
  if (status.stdout.trim()) throw new KilamuError('GIT', 'working tree has uncommitted changes: commit or stash them before merging writer branches');

  const out: MergeOutcome[] = [];
  for (const branch of branches) {
    const exists = await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    if (exists.exitCode !== 0) {
      out.push({ branch, status: 'error', conflicts: [], detail: 'branch not found' });
      continue;
    }
    const m = await git(root, ['merge', '--no-ff', '--no-edit', '-m', `Merge writer branch ${branch}`, `refs/heads/${branch}`]);
    if (m.exitCode === 0) {
      out.push({ branch, status: 'merged', conflicts: [], detail: 'merged with --no-ff' });
      continue;
    }
    const u = await git(root, ['diff', '--name-only', '--diff-filter=U']);
    const conflicts = u.stdout.split('\n').map((s) => s.trim()).filter(Boolean).sort();
    // Abort so the current branch is exactly as it was before this branch: no side wins silently.
    await git(root, ['merge', '--abort']);
    out.push({
      branch,
      status: conflicts.length ? 'conflict' : 'error',
      conflicts,
      detail: conflicts.length ? 'merge aborted: resolve these files by hand or re-plan' : (m.stderr || m.stdout).trim().slice(0, 500),
    });
  }
  return out;
}

export function renderMergeReport(outcomes: MergeOutcome[]): string {
  return outcomes
    .map((o) => `${o.branch}: ${o.status.toUpperCase()}${o.conflicts.length ? ` (${o.conflicts.join(', ')})` : ''}, ${o.detail}`)
    .join('\n');
}
