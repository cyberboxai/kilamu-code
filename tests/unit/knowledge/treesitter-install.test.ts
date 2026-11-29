import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertPrivate, installTreeSitter, missingFiles, readVerified, recentFailure } from '../../../src/knowledge/treesitter/install.ts';
import { PACKAGES, tarballUrl, type PinnedPackage } from '../../../src/knowledge/treesitter/manifest.ts';
import { prepareSyntax, syntaxMode } from '../../../src/knowledge/treesitter/runtime.ts';
import { readTar } from '../../../src/knowledge/treesitter/tar.ts';

/** A ustar archive holding `files` (name → content), plus optional raw entries of other types. */
function tar(files: Record<string, string>, extra: Array<{ name: string; type: string; body?: string }> = []): Buffer {
  const blocks: Buffer[] = [];
  const entry = (name: string, type: string, body: Buffer) => {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, 'utf8');
    h.write('0000644\0', 100);
    h.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write(type, 156);
    h.write('ustar\0', 257);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  };
  for (const e of extra) entry(e.name, e.type, Buffer.from(e.body ?? ''));
  for (const [name, content] of Object.entries(files)) entry(name, '0', Buffer.from(content));
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const integrity = (b: Buffer) => `sha512-${createHash('sha512').update(b).digest('base64')}`;

function fakePackage(content = 'grammar bytes'): { pkg: PinnedPackage; tgz: Buffer } {
  const tgz = gzipSync(tar({ 'package/grammar.wasm': content, 'package/LICENSE': 'MIT' }));
  return { tgz, pkg: { name: 'tree-sitter-fake', version: '1.0.0', integrity: integrity(tgz), size: tgz.length, files: [{ from: 'grammar.wasm', to: 'fake.wasm', sha256: sha256(content) }] } };
}

function fetchServing(body: Buffer, calls: string[] = [], status = 200, headers: Record<string, string> = {}): typeof fetch {
  return (async (url: string | URL) => {
    calls.push(String(url));
    return new Response(status === 200 ? new Uint8Array(body) : 'nope', { status, headers });
  }) as typeof fetch;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kilamu-ts-install-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('readTar', () => {
  it('returns regular files only, honouring pax long names', () => {
    const files = readTar(tar({ 'package/a.txt': 'A' }, [
      { name: 'package/link', type: '2' },
      { name: 'PaxHeader', type: 'x', body: '30 path=package/very/long/b.txt\n' },
      { name: 'ignored-short-name', type: '0', body: 'B' },
    ]));
    expect([...files.keys()].sort()).toEqual(['package/a.txt', 'package/very/long/b.txt']);
    expect(files.get('package/very/long/b.txt')!.toString()).toBe('B');
  });

  it('rejects a truncated archive', () => {
    expect(() => readTar(tar({ 'package/a.txt': 'hello' }).subarray(0, 515))).toThrow(expect.objectContaining({ code: 'TREESITTER_ARCHIVE' }));
  });
});

describe('installTreeSitter', () => {
  it('downloads once, verifies, and reuses the cache', async () => {
    const { pkg, tgz } = fakePackage();
    const calls: string[] = [];
    const r = await installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz, calls) });
    expect(r.downloaded).toEqual(['tree-sitter-fake@1.0.0']);
    expect(calls).toEqual(['https://registry.npmjs.org/tree-sitter-fake/-/tree-sitter-fake-1.0.0.tgz']);
    expect(readdirSync(dir)).toEqual(['fake.wasm']);
    expect(missingFiles(dir, [pkg])).toEqual([]);
    const again = await installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz, calls) });
    expect(again.downloaded).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('refuses a tarball that does not match its integrity, and writes nothing', async () => {
    const { pkg } = fakePackage();
    const other = gzipSync(tar({ 'package/grammar.wasm': 'tampered' }));
    await expect(installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(other) })).rejects.toMatchObject({ code: 'TREESITTER_INTEGRITY' });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses a file whose content does not match its pin, or that is missing', async () => {
    const { pkg, tgz } = fakePackage();
    await expect(installTreeSitter({ dir, packages: [{ ...pkg, files: [{ ...pkg.files[0]!, sha256: sha256('other') }] }], fetchImpl: fetchServing(tgz) }))
      .rejects.toMatchObject({ code: 'TREESITTER_INTEGRITY' });
    await expect(installTreeSitter({ dir, packages: [{ ...pkg, files: [{ from: 'absent.wasm', to: 'x.wasm', sha256: sha256('x') }] }], fetchImpl: fetchServing(tgz) }))
      .rejects.toMatchObject({ code: 'TREESITTER_INTEGRITY' });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('reports HTTP failures as download errors', async () => {
    const { pkg, tgz } = fakePackage();
    await expect(installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz, [], 404) })).rejects.toMatchObject({ code: 'TREESITTER_DOWNLOAD' });
  });

  it('a modified cached file counts as missing, so it is downloaded again', async () => {
    const { pkg, tgz } = fakePackage();
    await installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz) });
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'fake.wasm'), 'tampered');
    expect(missingFiles(dir, [pkg])).toEqual(['fake.wasm']);
  });
});

describe('pins and modes', () => {
  it('pins exact versions with SHA-512 integrity and SHA-256 per file, MIT licenses included', () => {
    for (const p of PACKAGES) {
      expect(p.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(p.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
      expect(tarballUrl(p)).toBe(`https://registry.npmjs.org/${p.name}/-/${p.name}-${p.version}.tgz`);
      for (const f of p.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(p.files.some((f) => f.from === 'LICENSE')).toBe(true);
    }
  });

  it('KILAMU_TREESITTER overrides the setting; off never touches the network; failures fall back', async () => {
    expect(syntaxMode('auto', { KILAMU_TREESITTER: 'off' })).toBe('off');
    expect(syntaxMode('off', { KILAMU_TREESITTER: 'auto' })).toBe('auto');
    expect(syntaxMode('off', { KILAMU_TREESITTER: 'bogus' })).toBe('off');
    expect(await prepareSyntax('off', { dir, fetchImpl: () => { throw new Error('no network expected'); } })).toEqual({ provider: null, status: { state: 'off' } });
    const failed = await prepareSyntax('auto', { dir, fetchImpl: (async () => { throw new Error('offline'); }) as typeof fetch });
    expect(failed.provider).toBeNull();
    expect(failed.status).toMatchObject({ state: 'unavailable' });
    expect(failed.status.detail).toMatch(/offline/);
    expect(existsSync(join(dir, 'web-tree-sitter.mjs'))).toBe(false);
  });
});

describe('cache safety (security review)', () => {
  const POSIX = process.platform !== 'win32';

  it.runIf(POSIX)('refuses a cache directory or file writable by group/others, a symlinked file, or a non-file', async () => {
    const { pkg, tgz } = fakePackage();
    await installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz) });
    expect(() => readVerified(dir, [pkg])).not.toThrow();
    chmodSync(dir, 0o777);
    expect(() => readVerified(dir, [pkg])).toThrow(expect.objectContaining({ code: 'TREESITTER_UNSAFE' }));
    chmodSync(dir, 0o700);
    chmodSync(join(dir, 'fake.wasm'), 0o666);
    expect(() => readVerified(dir, [pkg])).toThrow(expect.objectContaining({ code: 'TREESITTER_UNSAFE' }));
    rmSync(join(dir, 'fake.wasm'));
    const elsewhere = join(dir, '..', `kilamu-ts-elsewhere-${process.pid}`);
    writeFileSync(elsewhere, 'grammar bytes');
    try {
      symlinkSync(elsewhere, join(dir, 'fake.wasm'));
      expect(() => assertPrivate(join(dir, 'fake.wasm'), 'file')).toThrow(expect.objectContaining({ code: 'TREESITTER_UNSAFE' }));
      expect(missingFiles(dir, [pkg])).toEqual(['fake.wasm']);
    } finally {
      rmSync(elsewhere, { force: true });
    }
    rmSync(join(dir, 'fake.wasm'));
    mkdirSync(join(dir, 'fake.wasm'));
    expect(missingFiles(dir, [pkg])).toEqual(['fake.wasm']);
  });

  it.runIf(POSIX)('tightens a loose cache directory it owns before writing into it', async () => {
    chmodSync(dir, 0o775);
    const { pkg, tgz } = fakePackage();
    await installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz) });
    expect(() => assertPrivate(dir, 'dir')).not.toThrow();
  });

  it('cuts off a download larger than its pinned size, announced or not', async () => {
    const { pkg, tgz } = fakePackage();
    const small = { ...pkg, size: tgz.length - 1 };
    await expect(installTreeSitter({ dir, packages: [small], fetchImpl: fetchServing(tgz) })).rejects.toMatchObject({ code: 'TREESITTER_DOWNLOAD' });
    await expect(installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz, [], 200, { 'content-length': String(tgz.length + 10) }) })).rejects.toMatchObject({ code: 'TREESITTER_DOWNLOAD' });
    expect(readdirSync(dir).filter((f) => f.endsWith('.wasm'))).toEqual([]);
  });

  it('after a failed download, does not retry within the window and says so', async () => {
    const { pkg, tgz } = fakePackage();
    await expect(installTreeSitter({ dir, packages: [pkg], fetchImpl: fetchServing(tgz, [], 503) })).rejects.toMatchObject({ code: 'TREESITTER_DOWNLOAD' });
    expect(recentFailure(dir)).toBeInstanceOf(Date);
    expect(recentFailure(dir, Date.now() + 11 * 60_000)).toBeNull();
    const calls: string[] = [];
    const r = await prepareSyntax('auto', { dir, fetchImpl: fetchServing(tgz, calls) });
    expect(r.status).toMatchObject({ state: 'unavailable' });
    expect(r.status.detail).toMatch(/retrying after 10 minutes/);
    expect(calls).toEqual([]);
  });

  it.runIf(POSIX)('loadSyntax refuses to execute from a cache another user could write', async () => {
    const { loadSyntax } = await import('../../../src/knowledge/treesitter/runtime.ts');
    chmodSync(dir, 0o777);
    await expect(loadSyntax(dir)).rejects.toMatchObject({ code: 'TREESITTER_UNSAFE' });
  });
});

