import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isSensitiveResolved, safeResolve } from '../../../src/core/paths.ts';

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kilamu-paths-'));
  outside = mkdtempSync(join(tmpdir(), 'kilamu-outside-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.ts'), 'x');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const unsafe = expect.objectContaining({ code: 'UNSAFE_PATH' });

describe('safeResolve', () => {
  it('accepts existing and not-yet-created paths inside the project', () => {
    expect(safeResolve(root, 'src/a.ts')).toBe(join(root, 'src', 'a.ts'));
    expect(safeResolve(root, 'src/new/deeper/file.md')).toBe(join(root, 'src', 'new', 'deeper', 'file.md'));
    expect(safeResolve(root, '.')).toBe(root);
  });

  it('rejects lexical escapes and NUL bytes', () => {
    expect(() => safeResolve(root, '../x')).toThrow(unsafe);
    expect(() => safeResolve(root, join(outside, 'x'))).toThrow(unsafe);
    expect(() => safeResolve(root, 'a\0b')).toThrow(unsafe);
  });

  it('rejects an existing symlink that resolves outside, and allows one that stays inside', () => {
    writeFileSync(join(outside, 'secret.txt'), 's');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'leak.txt'));
    expect(() => safeResolve(root, 'leak.txt')).toThrow(unsafe);
    symlinkSync(join(root, 'src', 'a.ts'), join(root, 'alias.ts'));
    expect(safeResolve(root, 'alias.ts')).toBe(join(root, 'alias.ts'));
  });

  it('rejects a not-yet-created file under a symlinked directory that points outside', () => {
    symlinkSync(outside, join(root, 'out'), 'dir');
    expect(() => safeResolve(root, 'out/new.md')).toThrow(unsafe);
    expect(() => safeResolve(root, 'out/a/b/new.md')).toThrow(unsafe);
  });

  it('accepts names that merely start with "..", relative inside links and a symlinked root', () => {
    expect(safeResolve(root, '..cache/x')).toBe(join(root, '..cache', 'x'));
    symlinkSync('src', join(root, 'rel-link'), 'dir');
    expect(safeResolve(root, 'rel-link/new.ts')).toBe(join(root, 'rel-link', 'new.ts'));
    const alias = join(outside, 'proj-alias');
    symlinkSync(root, alias, 'dir');
    expect(safeResolve(alias, 'src/a.ts')).toBe(join(alias, 'src', 'a.ts'));
    expect(safeResolve(alias, 'src/new.md')).toBe(join(alias, 'src', 'new.md'));
  });

  // POSIX: lstat under a regular file is ENOTDIR. Windows reports ENOENT, so the walk stops at the
  // (inside) file and the path is accepted, which is still contained.
  it.skipIf(process.platform === 'win32')('reports unverifiable paths as UNSAFE_PATH, never a raw errno', () => {
    expect(() => safeResolve(root, 'src/a.ts/child')).toThrow(unsafe);
  });

  it.runIf(process.platform === 'win32')('rejects a new file under a junction that points outside', () => {
    symlinkSync(outside, join(root, 'j'), 'junction');
    expect(() => safeResolve(root, 'j/new.md')).toThrow(unsafe);
  });

  it('rejects a dangling symlink, which a write would follow outside the project', () => {
    symlinkSync(join(outside, 'not-yet.txt'), join(root, 'dangling.txt'));
    expect(() => safeResolve(root, 'dangling.txt')).toThrow(unsafe);
    expect(() => safeResolve(root, 'dangling.txt/child')).toThrow(unsafe);
  });

  it('isSensitiveResolved judges the name and the symlink target', () => {
    writeFileSync(join(root, '.env'), 'K=v');
    symlinkSync(join(root, '.env'), join(root, 'notes.md'));
    expect(isSensitiveResolved(root, join(root, '.env'))).toBe(true);
    expect(isSensitiveResolved(root, join(root, 'notes.md'))).toBe(true);
    expect(isSensitiveResolved(root, join(root, 'src', 'a.ts'))).toBe(false);
    expect(isSensitiveResolved(root, join(root, 'src', 'not-yet.ts'))).toBe(false);
  });
});
