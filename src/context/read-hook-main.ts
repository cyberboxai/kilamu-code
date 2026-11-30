/**
 * Slim entry point for the opt-in PostToolUse `Read` hook (hooks/track-read.sh, ADR-017).
 * Read runs often and starting the full CLI costs about 1.5 s (every module is loaded), so this imports
 * only what recording needs. Same contract as every Kilamu hook: no-op unless the project's data dir
 * was created by `kilamu init` for this user, never any output, and internal failures exit 0 (logged
 * to the trusted project's log, like `kilamu hook`).
 */
import { readStdin } from '../cli/args.ts';
import { Logger } from '../core/log.ts';
import { projectPaths, type ProjectPaths } from '../core/paths.ts';
import { isInitialized } from '../core/trust.ts';
import { observeHook } from '../observability/session-telemetry/observe.ts';
import { openRuntime } from '../runtime.ts';
import { ReadTracker } from './dedup.ts';
import { recordReadPayload } from './read-hook.ts';

const started = performance.now();
let trusted: ProjectPaths | null = null;
try {
  const raw = await readStdin(4 * 1024 * 1024);
  const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const payload = parsed as Record<string, unknown>;
    const root = process.env.CLAUDE_PROJECT_DIR ?? (typeof payload.cwd === 'string' ? payload.cwd : process.cwd());
    const paths = projectPaths(root);
    if (isInitialized(paths)) {
      trusted = paths;
      const rt = openRuntime({ root });
      try {
        if (rt.config.context.trackReads) {
          let ok = false;
          try {
            recordReadPayload(payload, rt.paths.root, new ReadTracker(rt.db));
            ok = true;
          } finally {
            observeHook(rt, 'track-read', payload, ok, performance.now() - started);
          }
        }
      } finally {
        rt.close();
      }
    }
  }
} catch (e) {
  // A hook must never break the session; failures are visible in the trusted project's log only.
  if (trusted) new Logger(trusted.logsDir, 'hook').error('hook.failed', { event: 'track-read', error: (e as Error).message.slice(0, 300) });
}
process.exitCode = 0;
