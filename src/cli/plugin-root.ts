import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../core/fsx.ts';
import { userConfigDir } from '../core/paths.ts';

/**
 * The user-scope pointer to the installed plugin root, read by the update-safe statusline shim.
 * Kept apart from `statusline.ts` so the SessionStart hook can update it without loading the HUD.
 */
export function pluginRootPointer(): string {
  return join(userConfigDir(), 'plugin-root');
}

/** Record where the plugin currently lives (SessionStart hook + install). Cheap, idempotent, symlink-safe. */
export function recordPluginRoot(root: string): void {
  if (!root || /[\r\n]/.test(root) || !existsSync(join(root, 'bin', 'kilamu'))) return;
  const pointer = pluginRootPointer();
  try {
    if (existsSync(pointer) && readFileSync(pointer, 'utf8').trim() === root) return;
    mkdirSync(userConfigDir(), { recursive: true, mode: 0o700 });
    writeFileAtomic(pointer, `${root}\n`, { refuseSymlinkTarget: true });
  } catch {
    // best effort: the shim falls back to the install-time root
  }
}
