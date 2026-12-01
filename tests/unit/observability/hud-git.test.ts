import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { gitInfo, parsePorcelainV2, probeGit, readHeadBranch } from '../../../src/observability/hud/git.ts';

const tmp = mkdtempSync(join(tmpdir(), 'kilamu-hud-git-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ZERO = { staged: 0, modified: 0, untracked: 0, conflicts: 0, stashes: 0 };

describe('parsePorcelainV2', () => {
  it('counts staged, modified, untracked, conflicted paths, stashes and ahead/behind', () => {
    const out = [
      '# branch.oid 0123456789abcdef0123456789abcdef01234567',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '# stash 3',
      '1 M. N... 100644 100644 100644 a a staged.ts',
      '1 .M N... 100644 100644 100644 a a modified.ts',
      '1 MM N... 100644 100644 100644 a a both.ts',
      '2 R. N... 100644 100644 100644 a a R100 new.ts\told.ts',
      'u UU N... 100644 100644 100644 100644 a a a conflict.ts',
      '? untracked.ts',
      '? newdir/',
      '! ignored.log',
    ].join('\n');
    expect(parsePorcelainV2(out)).toEqual({
      branch: 'main', detached: false, changed: 5, ahead: 2, behind: 1,
      staged: 3, modified: 2, untracked: 2, conflicts: 1, stashes: 3,
    });
  });

  it('reports a clean branch with every count at zero and no upstream as null ahead/behind', () => {
    expect(parsePorcelainV2('# branch.oid abc\n# branch.head main\n')).toEqual({ branch: 'main', detached: false, changed: 0, ahead: null, behind: null, ...ZERO });
  });

  it('reports a detached HEAD by its short commit, and an unborn branch by name', () => {
    expect(parsePorcelainV2('# branch.oid abcdef1234\n# branch.head (detached)\n')).toMatchObject({ branch: 'abcdef1', detached: true });
    expect(parsePorcelainV2('# branch.oid (initial)\n# branch.head main\n')).toMatchObject({ branch: 'main', detached: false, changed: 0 });
    expect(parsePorcelainV2('# branch.oid (initial)\n# branch.head (detached)\n')).toMatchObject({ branch: null, detached: true });
  });

  it('returns null without a branch header and ignores a malformed stash header', () => {
    expect(parsePorcelainV2('')).toBeNull();
    expect(parsePorcelainV2('# branch.head main\n# stash x\n')).toMatchObject({ stashes: 0 });
  });

  it('sanitises a hostile branch name', () => {
    expect(parsePorcelainV2('# branch.head evil\u001b[31m\n')!.branch).toBe('evil [31m');
  });
});

describe('readHeadBranch', () => {
  it('knows only the branch: every count is null (not measured)', () => {
    const repo = join(tmp, 'head-only');
    mkdirSync(join(repo, '.git'), { recursive: true });
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/x\n');
    expect(readHeadBranch(repo)).toEqual({ branch: 'feature/x', detached: false, changed: null, ahead: null, behind: null, staged: null, modified: null, untracked: null, conflicts: null, stashes: null });
  });
});

const hasGit = spawnSync('git', ['--version']).status === 0;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', ['-c', 'user.email=hud@test', '-c', 'user.name=hud', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0 && !(args[0] === 'merge')) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

describe.skipIf(!hasGit)('gitInfo when the probe fails', () => {
  it('still shows the branch from .git/HEAD, with every count unknown, instead of "not a repository"', () => {
    // A .git directory holding only HEAD is not a repository to git: `git status` fails here.
    const repo = join(tmp, 'broken');
    mkdirSync(join(repo, '.git'), { recursive: true });
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/big-repo\n');
    expect(probeGit(repo)).toBeNull();
    expect(gitInfo(repo, { ttlMs: 0, cacheDir: join(tmp, 'unused') })).toEqual({ branch: 'big-repo', detached: false, changed: null, ahead: null, behind: null, staged: null, modified: null, untracked: null, conflicts: null, stashes: null });
  });
});

describe.skipIf(!hasGit)('probeGit on a real repository', () => {
  it('measures every symbol, including a conflict, a stash and ahead/behind', () => {
    const origin = join(tmp, 'origin');
    const repo = join(tmp, 'work');
    mkdirSync(origin);
    git(origin, 'init', '-q', '--bare');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'base\n');
    writeFileSync(join(repo, 'b.txt'), 'base\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    // Upstream moves on: a.txt changed remotely (one commit behind once fetched).
    git(repo, 'switch', '-q', '-c', 'other');
    writeFileSync(join(repo, 'a.txt'), 'theirs\n');
    git(repo, 'commit', '-q', '-am', 'theirs');
    git(repo, 'push', '-q', 'origin', 'other:main');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'fetch', '-q');
    // Local commit (ahead) touching the same line, then merge the upstream: a conflict.
    writeFileSync(join(repo, 'a.txt'), 'ours\n');
    git(repo, 'commit', '-q', '-am', 'ours');
    writeFileSync(join(repo, 'c.txt'), 'stash me\n');
    git(repo, 'add', 'c.txt');
    git(repo, 'stash', '-q');
    git(repo, 'merge', '-q', 'origin/main');
    writeFileSync(join(repo, 'b.txt'), 'staged\n');
    git(repo, 'add', 'b.txt');
    writeFileSync(join(repo, 'b.txt'), 'staged then edited\n');
    writeFileSync(join(repo, 'new.txt'), 'untracked\n');

    expect(probeGit(repo)).toEqual({
      branch: 'main', detached: false, changed: 2, ahead: 1, behind: 1,
      staged: 1, modified: 1, untracked: 1, conflicts: 1, stashes: 1,
    });
  });

  it('reports a clean repository without an upstream, and ignores cache entries of an older shape', () => {
    const repo = join(tmp, 'clean');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    const cacheDir = join(tmp, 'cache');
    mkdirSync(cacheDir);
    const first = gitInfo(repo, { ttlMs: 60_000, cacheDir, nowMs: 1_000 });
    expect(first).toEqual({ branch: 'main', detached: false, changed: 0, ahead: null, behind: null, ...ZERO });
    // A v1 entry (no `v`) for the same directory is not trusted: the probe runs again.
    const file = readdirSync(cacheDir).find((f) => f.startsWith('git-'));
    writeFileSync(join(cacheDir, file!), JSON.stringify({ dir: repo, at: 1_000, info: { branch: 'stale', detached: false, changed: 0, ahead: null, behind: null } }));
    expect(gitInfo(repo, { ttlMs: 60_000, cacheDir, nowMs: 2_000 })!.branch).toBe('main');
  });
});
