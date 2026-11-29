import { projectPaths } from '../core/paths.ts';
import { isInitialized } from '../core/trust.ts';
import { recordPluginRoot } from './plugin-root.ts';

/**
 * The cheap part of `kilamu hook <event>`, shared by the full runner (hooks.ts). Hooks fire in every
 * project where the plugin is enabled, and most were never initialised: for those, the whole hook is
 * this no-op, so `cli.ts` answers it without loading the hook modules (and their dependencies).
 */
export interface HookOutcome {
  stdout?: string;
  stderr?: string;
  exitCode: number;
}

export type Payload = Record<string, unknown>;

export const HOOK_EVENTS: ReadonlySet<string> = new Set(['session-start', 'pre-compact', 'task-completed', 'post-tool-use', 'session-end']);

export function projectRoot(p: Payload): string {
  return process.env.CLAUDE_PROJECT_DIR ?? (typeof p.cwd === 'string' ? p.cwd : process.cwd());
}

/** Parse a hook payload; null when it is not a JSON object (the hook then does nothing). */
export function parsePayload(raw: string): Payload | null {
  try {
    const parsed = raw.trim() ? (JSON.parse(raw) as unknown) : {};
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Payload) : null;
  } catch {
    return null;
  }
}

/**
 * Everything a hook does before it needs the project's state. Returns the final outcome when the hook
 * ends here (unparseable payload, or a project without trusted Kilamu state), or null when the full
 * handler must run. Unknown events always go to the full runner, which reports them.
 */
export function hookPrelude(event: string, payload: Payload | null): HookOutcome | null {
  if (!HOOK_EVENTS.has(event)) return null;
  if (!payload) return { exitCode: 0 };
  // Keep the update-safe statusline shim pointed at the installed plugin version
  // (user-scope pointer; written only when it changes; runs in every project).
  if (event === 'session-start' && process.env.CLAUDE_PLUGIN_ROOT) recordPluginRoot(process.env.CLAUDE_PLUGIN_ROOT);
  return isInitialized(projectPaths(projectRoot(payload))) ? null : { exitCode: 0 };
}
