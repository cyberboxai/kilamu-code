import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { userConfigDir } from '../../core/paths.ts';
import type { GlyphSetting } from './theme.ts';
import type { ShowFlags, StatuslinePreset } from './layout.ts';

/** The installed Kilamu Code version, from the plugin manifest (never Claude Code's version). */
export function kilamuVersion(pluginRoot: string = resolve(import.meta.dirname, '..', '..', '..')): string | null {
  try {
    const v = (JSON.parse(readFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Where the HUD caches git probes (user scope: the statusline also runs in uninitialised projects). */
export function hudCacheDir(): string {
  return join(userConfigDir(), 'cache');
}

/** Usable statusline width: `COLUMNS` minus Claude Code's 4-column margin and the configured padding. Null when unknown. */
export function statuslineWidth(env: Record<string, string | undefined> = process.env, padding = 0): number | null {
  const cols = Number(env.COLUMNS);
  if (!Number.isInteger(cols) || cols <= 0) return null;
  return Math.max(1, cols - 4 - 2 * Math.max(0, padding));
}

export interface HudSettings {
  preset: StatuslinePreset;
  glyphs: GlyphSetting;
  colors: boolean;
  gitTtlSec: number;
  show: ShowFlags;
}
