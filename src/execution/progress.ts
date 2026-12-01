import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../core/ids.ts';
import { isInside } from '../core/paths.ts';

/**
 * Diff progress between attempts (practice 20). A retry whose owned files are byte identical to an
 * earlier submitted attempt made no progress: Kilamu blocks it instead of burning another attempt.
 */
const SKIP_DIRS = new Set(['.git', 'node_modules', '.kilamu']);
const MAX_FILES = 5_000;

function walk(root: string, rel: string, out: Map<string, string>): void {
  let entries;
  try {
    entries = readdirSync(join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.size >= MAX_FILES) return;
    const child = `${rel}${e.name}`;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(root, `${child}/`, out);
    } else if (e.isFile()) {
      out.set(child, sha256(readFileSync(join(root, child))));
    }
  }
}

/** Content fingerprint of a task's owned paths (files, and directories ending in "/"). */
export function ownedFingerprint(root: string, owned: string[]): string {
  const hashes = new Map<string, string>();
  for (const f of [...owned].sort()) {
    const abs = join(root, f);
    if (!isInside(root, abs)) continue;
    if (f.endsWith('/')) walk(root, f, hashes);
    else {
      try {
        hashes.set(f, statSync(abs).isFile() ? sha256(readFileSync(abs)) : 'not-a-file');
      } catch {
        hashes.set(f, 'missing');
      }
    }
  }
  return sha256(JSON.stringify([...hashes.entries()].sort()));
}

/** True when the current fingerprint equals one an earlier attempt already submitted. */
export function noDiffProgress(earlier: Array<string | null | undefined>, current: string): boolean {
  return earlier.includes(current);
}
