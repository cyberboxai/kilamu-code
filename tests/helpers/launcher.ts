import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';

/** True where POSIX permission bits are meaningful (not Windows, where ACLs apply instead). */
export const POSIX_MODES = process.platform !== 'win32';

/**
 * Run a `#!/bin/sh` script (the `bin/kilamu` launcher, the statusline shim).
 * Windows cannot execute shell scripts directly. Claude Code runs hook and
 * statusline commands there through Git Bash, so the tests do the same via
 * Git's `sh` (forward-slash path, which MSYS accepts).
 */
export function runScript(script: string, args: string[], opts: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string> {
  if (process.platform === 'win32') return spawnSync('sh', [script.replace(/\\/g, '/'), ...args], opts);
  return spawnSync(script, args, opts);
}
