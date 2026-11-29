import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { KilamuError } from '../../core/errors.ts';
import { userConfigDir } from '../../core/paths.ts';
import { PACKAGES, REVISION, tarballUrl, type PinnedPackage } from './manifest.ts';
import { readTar } from './tar.ts';

/** Where the pinned files live: `$KILAMU_TREESITTER_DIR` (resolved), else `<user config dir>/tree-sitter/r<REVISION>`. */
export function treeSitterDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.KILAMU_TREESITTER_DIR ? resolve(env.KILAMU_TREESITTER_DIR) : join(userConfigDir(), 'tree-sitter', `r${REVISION}`);
}

/** Largest cached file accepted (the biggest pinned file is about 1.5 MB). */
const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** After a failed download, wait this long before trying again (offline machines would otherwise retry every run). */
const RETRY_AFTER_MS = 10 * 60_000;
const FAILURE_MARKER = '.download-failed';
const POSIX = process.platform !== 'win32';

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/**
 * The cache must be private: a real directory or regular file (never a symlink), owned by this user,
 * writable by nobody else. Otherwise another user could swap a file between its check and its use.
 * Ownership and mode are POSIX notions; on Windows the folder's ACLs apply instead (KNOWN_ISSUES.md).
 */
export function assertPrivate(path: string, kind: 'dir' | 'file'): void {
  const st = lstatSync(path);
  const typeOk = kind === 'dir' ? st.isDirectory() : st.isFile() && st.size <= MAX_FILE_BYTES;
  const uid = process.getuid?.();
  const ownerOk = !POSIX || uid === undefined || st.uid === uid;
  const modeOk = !POSIX || (st.mode & 0o022) === 0;
  if (!typeOk || !ownerOk || !modeOk) {
    const why = !typeOk ? (kind === 'dir' ? 'not a directory' : 'not a regular file of plausible size') : !ownerOk ? 'owned by another user' : 'writable by group or others';
    throw new KilamuError('TREESITTER_UNSAFE', `Tree-sitter cache ${kind} ${path} is unsafe (${why}); refusing to use it`);
  }
}

/**
 * Read every pinned file once and check it in memory. The returned bytes are the only ones Kilamu
 * executes, so a file swapped on disk after this check cannot run.
 */
export function readVerified(dir: string, packages: readonly PinnedPackage[] = PACKAGES): Map<string, Buffer> {
  assertPrivate(dir, 'dir');
  const out = new Map<string, Buffer>();
  for (const p of packages) {
    for (const f of p.files) {
      const path = join(dir, f.to);
      assertPrivate(path, 'file');
      const body = readFileSync(path);
      if (sha256(body) !== f.sha256) throw new KilamuError('TREESITTER_INTEGRITY', `${f.to} in ${dir} does not match its pinned SHA-256`);
      out.set(f.to, body);
    }
  }
  return out;
}

/** Pinned files missing from `dir`, not regular files, or whose content does not match their pinned SHA-256. */
export function missingFiles(dir: string, packages: readonly PinnedPackage[] = PACKAGES): string[] {
  const out: string[] = [];
  for (const p of packages) {
    for (const f of p.files) {
      const path = join(dir, f.to);
      try {
        const st = lstatSync(path);
        if (!st.isFile() || st.size > MAX_FILE_BYTES || sha256(readFileSync(path)) !== f.sha256) out.push(f.to);
      } catch {
        out.push(f.to);
      }
    }
  }
  return out;
}

/** When the last download failed, if it was within the retry window. */
export function recentFailure(dir: string, now = Date.now()): Date | null {
  try {
    const at = statSync(join(dir, FAILURE_MARKER)).mtimeMs;
    return now - at < RETRY_AFTER_MS ? new Date(at) : null;
  } catch {
    return null;
  }
}

export interface InstallResult {
  dir: string;
  /** Packages downloaded in this call (empty when everything was already cached). */
  downloaded: string[];
  bytes: number;
}

export interface InstallOptions {
  dir?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  packages?: readonly PinnedPackage[];
  /** Told before anything is downloaded (the CLI prints it to stderr). */
  notify?: (message: string) => void;
}

/** Create the cache directory privately; tighten our own directory if its mode is too loose. */
function preparePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (POSIX) {
    const st = lstatSync(dir);
    if (st.isDirectory() && st.uid === process.getuid?.() && (st.mode & 0o022) !== 0) chmodSync(dir, 0o700);
  }
  assertPrivate(dir, 'dir');
}

async function download(p: PinnedPackage, doFetch: typeof fetch, timeoutMs: number): Promise<Buffer> {
  const url = tarballUrl(p);
  const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const max = p.size;
  if (Number(res.headers.get('content-length') ?? 0) > max) throw new Error(`tarball larger than its pinned ${max} bytes`);
  if (!res.body) throw new Error('empty response');
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
    n += chunk.length;
    if (n > max) throw new Error(`tarball larger than its pinned ${max} bytes`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Make sure every pinned file is in the cache, downloading only the packages that lack a file.
 * Each tarball must match its npm SHA-512 integrity (checked before it is decompressed) and each
 * extracted file its pinned SHA-256; anything else is refused and nothing is written. Writes are
 * atomic (temp file + rename) into a private directory.
 */
export async function installTreeSitter(opts: InstallOptions = {}): Promise<InstallResult> {
  const dir = opts.dir ?? treeSitterDir();
  const packages = opts.packages ?? PACKAGES;
  const doFetch = opts.fetchImpl ?? fetch;
  const result: InstallResult = { dir, downloaded: [], bytes: 0 };
  const missing = new Set(missingFiles(dir, packages));
  const needed = packages.filter((p) => p.files.some((f) => missing.has(f.to)));
  if (needed.length === 0) return result;
  preparePrivateDir(dir);
  const total = needed.reduce((n, p) => n + p.size, 0);
  opts.notify?.(`Kilamu: downloading Tree-sitter parsers (${(total / 1e6).toFixed(1)} MB, pinned) from ${tarballUrl(needed[0]!).split('/').slice(0, 3).join('/')}…`);
  for (const p of needed) {
    let tgz: Buffer;
    try {
      tgz = await download(p, doFetch, opts.timeoutMs ?? 60_000);
    } catch (e) {
      writeFileSync(join(dir, FAILURE_MARKER), new Date().toISOString(), { mode: 0o600 });
      throw new KilamuError('TREESITTER_DOWNLOAD', `Could not download ${p.name}@${p.version} from ${tarballUrl(p)}: ${(e as Error).message}`);
    }
    const [algo, expected] = p.integrity.split('-', 2) as [string, string];
    const actual = createHash(algo).update(tgz).digest('base64');
    if (actual !== expected) throw new KilamuError('TREESITTER_INTEGRITY', `${p.name}@${p.version}: tarball does not match its pinned ${algo} integrity`);
    const entries = readTar(gunzipSync(tgz));
    const verified: Array<[string, Buffer]> = [];
    for (const f of p.files) {
      const body = entries.get(`package/${f.from}`);
      if (!body) throw new KilamuError('TREESITTER_INTEGRITY', `${p.name}@${p.version}: ${f.from} is missing from the tarball`);
      if (sha256(body) !== f.sha256) throw new KilamuError('TREESITTER_INTEGRITY', `${p.name}@${p.version}: ${f.from} does not match its pinned SHA-256`);
      verified.push([f.to, body]);
    }
    for (const [to, body] of verified) {
      const target = join(dir, to);
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      try {
        writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' });
        renameSync(tmp, target);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    result.downloaded.push(`${p.name}@${p.version}`);
    result.bytes += tgz.length;
  }
  if (existsSync(join(dir, FAILURE_MARKER))) rmSync(join(dir, FAILURE_MARKER), { force: true });
  return result;
}
