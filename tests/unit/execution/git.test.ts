import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uncommittedPaths } from '../../../src/execution/git.ts';

let root: string;
const git = (...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${r.stderr}`);
  return r;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-git-'));
  git('init', '-q');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.js'), 'a\n');
  writeFileSync(join(root, 'src', 'b.js'), 'b\n');
  writeFileSync(join(root, 'other.js'), 'o\n');
  writeFileSync(join(root, 'src', 'sp ace é.js'), 's\n');
  writeFileSync(join(root, 'src', '[id].js'), 'g\n');
  writeFileSync(join(root, 'src', 'i.js'), 'i\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('uncommittedPaths', () => {
  it('lists owned files that are modified, staged or new, and nothing else', async () => {
    expect(await uncommittedPaths(root, ['src/a.js', 'src/b.js'])).toEqual([]);
    writeFileSync(join(root, 'src', 'a.js'), 'changed\n');
    writeFileSync(join(root, 'other.js'), 'changed too\n');
    writeFileSync(join(root, 'src', 'new.js'), 'n\n');
    expect(await uncommittedPaths(root, ['src/a.js', 'src/b.js'])).toEqual(['src/a.js']);
    expect(await uncommittedPaths(root, ['src/'])).toEqual(['src/a.js', 'src/new.js']);
    expect(await uncommittedPaths(root, ['src'])).toEqual(['src/a.js', 'src/new.js']); // a directory without "/"
    expect(await uncommittedPaths(root, [''])).toEqual(['other.js', 'src/a.js', 'src/new.js']); // the whole root, not a git error
    git('add', 'src/b.js');
    writeFileSync(join(root, 'src', 'b.js'), 'staged later\n');
    expect(await uncommittedPaths(root, ['src/b.js'])).toEqual(['src/b.js']);
  });

  it('is empty without owned paths or outside a git repository', async () => {
    expect(await uncommittedPaths(root, [])).toEqual([]);
    const plain = mkdtempSync(join(tmpdir(), 'kilamu-nogit-'));
    try {
      writeFileSync(join(plain, 'x.js'), 'x');
      expect(await uncommittedPaths(plain, ['x.js'])).toEqual([]);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('reports deleted and renamed files (index and work-tree renames) without stray paths', async () => {
    unlinkSync(join(root, 'src', 'b.js'));
    expect(await uncommittedPaths(root, ['src/b.js'])).toEqual(['src/b.js']);
    git('checkout', '--', 'src/b.js');
    git('mv', 'src/a.js', 'src/moved.js');
    expect(await uncommittedPaths(root, ['src/'])).toEqual(['src/a.js', 'src/moved.js']);
    git('commit', '-qm', 'mv');
    renameSync(join(root, 'src', 'b.js'), join(root, 'src', 'renamed.js'));
    git('add', '-N', 'src/renamed.js'); // intent-to-add: a rename in the work-tree column
    expect(await uncommittedPaths(root, ['src/'])).toEqual(['src/b.js', 'src/renamed.js']);
  });

  it('takes paths literally: spaces, unicode, glob characters and pathspec magic', async () => {
    writeFileSync(join(root, 'src', 'sp ace é.js'), 'changed\n');
    writeFileSync(join(root, 'src', 'i.js'), 'changed\n');
    expect(await uncommittedPaths(root, ['src/sp ace é.js'])).toEqual(['src/sp ace é.js']);
    expect(await uncommittedPaths(root, ['src/[id].js'])).toEqual([]); // not a glob matching src/i.js
    expect(await uncommittedPaths(root, [':(top)'])).toEqual([]);
  });

  it('reports paths relative to a root that is a subdirectory of the repository', async () => {
    writeFileSync(join(root, 'src', 'a.js'), 'changed\n');
    writeFileSync(join(root, 'other.js'), 'changed\n');
    expect(await uncommittedPaths(join(root, 'src'), ['a.js', 'b.js'])).toEqual(['a.js']);
  });

  it.skipIf(process.platform === 'win32')('runs no clean filter the repository configures', async () => {
    const marker = join(root, 'FILTER_RAN');
    writeFileSync(join(root, '.gitattributes'), '*.js filter=x\n');
    git('config', 'filter.x.clean', `touch '${marker}'; cat`);
    git('config', 'filter.x.required', 'true');
    writeFileSync(join(root, 'src', 'a.js'), 'z\n'); // same size: git must read the content, through the filter
    expect(await uncommittedPaths(root, ['src/a.js'])).toEqual(['src/a.js']);
    expect(existsSync(marker)).toBe(false);
  });
});
