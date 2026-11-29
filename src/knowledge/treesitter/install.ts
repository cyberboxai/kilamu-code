import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { KilamuError } from '../../core/errors.ts';
import { userConfigDir } from '../../core/paths.ts';
import { PACKAGES, REVISION, tarballUrl, type PinnedPackage } from './manifest.ts';
import { readTar } from './tar.ts';

/** Where the pinned files live: `$KILAMU_TREESITTER_DIR`, else `<user config dir>/tree-sitter/r<REVISION>`. */
export function treeSitterDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.KILAMU_TREESITTER_DIR ? env.KILAMU_TREESITTER_DIR : join(userConfigDir(), 'tree-sitter', `r${REVISION}`);
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** Pinned files missing from `dir` or whose content does not match their pinned SHA-256. */
export function missingFiles(dir: string, packages: readonly PinnedPackage[] = PACKAGES): string[] {
  const out: string[] = [];
  for (const p of packages) {
    for (const f of p.files) {
      const path = join(dir, f.to);
      if (!existsSync(path) || sha256(readFileSync(path)) !== f.sha256) out.push(f.to);
    }
  }
  return out;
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
}

/**
 * Make sure every pinned file is in the cache, downloading only the packages that lack a file.
 * Each tarball must match its npm SHA-512 integrity and each extracted file its pinned SHA-256;
 * anything else is refused and nothing is written. Writes are atomic (temp file + rename).
 */
export async function installTreeSitter(opts: InstallOptions = {}): Promise<InstallResult> {
  const dir = opts.dir ?? treeSitterDir();
  const packages = opts.packages ?? PACKAGES;
  const doFetch = opts.fetchImpl ?? fetch;
  const result: InstallResult = { dir, downloaded: [], bytes: 0 };
  const missing = new Set(missingFiles(dir, packages));
  const needed = packages.filter((p) => p.files.some((f) => missing.has(f.to)));
  if (needed.length === 0) return result;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const p of needed) {
    const url = tarballUrl(p);
    let tgz: Buffer;
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000), redirect: 'error' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      tgz = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw new KilamuError('TREESITTER_DOWNLOAD', `Could not download ${p.name}@${p.version} from ${url}: ${(e as Error).message}`);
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
  return result;
}
