import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReadTracker } from '../../../src/context/dedup.ts';
import { READ_HASH_MAX_BYTES, recordReadPayload } from '../../../src/context/read-hook.ts';
import { openRuntime, type Runtime } from '../../../src/runtime.ts';

let root: string;
let outside: string;
let rt: Runtime;
let tracker: ReadTracker;

beforeEach(() => {
  delete process.env.KILAMU_DATA_DIR;
  root = mkdtempSync(join(tmpdir(), 'kilamu-readhook-'));
  outside = mkdtempSync(join(tmpdir(), 'kilamu-readhook-out-'));
  rt = openRuntime({ root, create: true });
  tracker = new ReadTracker(rt.db);
});
afterEach(() => {
  rt.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const read = (file: string, extra: Record<string, unknown> = {}) => recordReadPayload({ session_id: 's1', tool_name: 'Read', tool_input: { file_path: file, ...extra } }, root, tracker);
const sha = (key: string) => (rt.db.prepare('SELECT sha256 FROM file_reads WHERE session_id = ? AND path = ?').get('s1', key) as { sha256: string | null } | undefined)?.sha256;

describe('recordReadPayload hardening (ADR-017 review)', () => {
  it('never reads FIFOs or devices, and returns immediately', () => {
    const fifo = join(root, 'pipe.md');
    const made = spawnSync('mkfifo', [fifo]);
    if (made.status === 0) {
      const t0 = Date.now();
      expect(read(fifo)).toBe('pipe.md');
      expect(Date.now() - t0).toBeLessThan(2_000);
      expect(sha('pipe.md')).toBeNull();
    }
    // A symlink to a device resolves outside the project and is not recorded at all (POSIX: no /dev on Windows).
    if (process.platform !== 'win32') {
      symlinkSync('/dev/zero', join(root, 'zero.md'));
      const t1 = Date.now();
      expect(read(join(root, 'zero.md'))).toBeNull();
      expect(Date.now() - t1).toBeLessThan(2_000);
    }
  });

  it('hashes the checked path, not a raw `link/../x` form that the OS would resolve outside', () => {
    mkdirSync(join(outside, 'deep'), { recursive: true });
    writeFileSync(join(outside, 'notes.md'), 'outside\n');
    writeFileSync(join(root, 'notes.md'), 'inside\n');
    symlinkSync(join(outside, 'deep'), join(root, 'lnk'), 'dir');
    // Built with `sep`, not join(): join() would normalise the `..` away.
    expect(read([root, 'lnk', '..', 'notes.md'].join(sep))).toBe('notes.md');
    expect(sha('notes.md')).toBe(createHash('sha256').update('inside\n').digest('hex'));
  });

  it('ignores a harmless-looking name that links to a sensitive file inside the project', () => {
    writeFileSync(join(root, '.env'), 'API_KEY=x\n');
    symlinkSync(join(root, '.env'), join(root, 'notes.md'));
    expect(read(join(root, 'notes.md'))).toBeNull();
    expect(tracker.stats('s1').totalReads).toBe(0);
  });

  it('ignores symlinks to files outside the project and sensitive paths', () => {
    writeFileSync(join(outside, 'secret.json'), '{"k":1}\n');
    symlinkSync(join(outside, 'secret.json'), join(root, 'link.json'));
    expect(read(join(root, 'link.json'))).toBeNull();
    writeFileSync(join(root, '.env'), 'API_KEY=x\n');
    expect(read(join(root, '.env'))).toBeNull();
    expect(tracker.stats('s1').totalReads).toBe(0);
  });

  it('hashes regular files up to the cap only, and treats offset 0/1 as a full read', () => {
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    expect(read(join(root, 'a.ts'))).toBe('a.ts');
    expect(read(join(root, 'a.ts'), { offset: 1 })).toBe('a.ts');
    expect(read(join(root, 'a.ts'), { offset: 0 })).toBe('a.ts');
    expect(read(join(root, 'a.ts'), { offset: 20, limit: 10 })).toBe('a.ts#L20+10');
    expect(tracker.stats('s1')).toEqual({ files: 2, totalReads: 4, duplicateReads: 2, unchangedRepeats: 2 });
    writeFileSync(join(root, 'big.log'), Buffer.alloc(READ_HASH_MAX_BYTES + 1));
    expect(read(join(root, 'big.log'))).toBe('big.log');
    expect(sha('big.log')).toBeNull();
  });
});
