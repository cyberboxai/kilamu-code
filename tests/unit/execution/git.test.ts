import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uncommittedPaths } from '../../../src/execution/git.ts';

let root: string;
const git = (...a: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: root, encoding: 'utf8' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-git-'));
  git('init', '-q');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.js'), 'a\n');
  writeFileSync(join(root, 'src', 'b.js'), 'b\n');
  writeFileSync(join(root, 'other.js'), 'o\n');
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
});
