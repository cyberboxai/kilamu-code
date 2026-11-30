/**
 * Slim entry point for the session-telemetry hook (hooks/telemetry.sh, registered `async: true` so it
 * never delays Claude Code). It fires on every tool call, so it imports only what recording needs, not
 * the full CLI. Same contract as every Kilamu hook: no-op unless the project's data dir was created by
 * `kilamu init` for this user, never any output, and internal failures exit 0 (logged to the trusted
 * project's log only).
 */
import { readStdin } from '../../cli/args.ts';
import { loadConfig } from '../../core/config.ts';
import { Logger } from '../../core/log.ts';
import { projectPaths, type ProjectPaths } from '../../core/paths.ts';
import { isInitialized } from '../../core/trust.ts';
import { observeHook } from './observe.ts';

const started = performance.now();
let trusted: ProjectPaths | null = null;
const trustedRoot = (root: string): ProjectPaths | null => {
  const paths = projectPaths(root);
  return isInitialized(paths) ? paths : null;
};
try {
  // Claude Code sets CLAUDE_PROJECT_DIR for hooks: establish trust before reading stdin, so even an
  // unreadable (oversized) payload is logged in a trusted project instead of vanishing.
  if (process.env.CLAUDE_PROJECT_DIR) trusted = trustedRoot(process.env.CLAUDE_PROJECT_DIR);
  // Large tool responses arrive on stdin too; they are parsed only to read the few fields telemetry needs.
  const raw = await readStdin(64 * 1024 * 1024);
  const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const payload = parsed as Record<string, unknown>;
    if (!process.env.CLAUDE_PROJECT_DIR) trusted = trustedRoot(typeof payload.cwd === 'string' ? payload.cwd : process.cwd());
    if (trusted) {
      // Only the telemetry database is opened: the execution database is never touched on this path.
      const ctx = { paths: trusted, config: loadConfig(trusted), log: new Logger(trusted.logsDir, 'hook') };
      const event = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
      observeHook(ctx, `telemetry:${event}`, payload, true, performance.now() - started, { platform: true, background: true });
    }
  }
} catch (e) {
  if (trusted) new Logger(trusted.logsDir, 'hook').error('hook.failed', { event: 'telemetry', error: (e as Error).message.slice(0, 300) });
}
process.exitCode = 0;
