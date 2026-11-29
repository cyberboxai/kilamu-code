/**
 * Slim entry point for the opt-in PostToolUse `Read` hook (hooks/track-read.sh, ADR-017).
 * Read runs often and starting the full CLI costs about 1 s (every module is loaded), so this imports
 * only what recording needs. Same contract as every Kilamu hook: no-op unless the project's data dir
 * was created by `kilamu init` for this user, never any output, and internal failures exit 0.
 */
import { readStdin } from '../cli/args.ts';
import { projectPaths } from '../core/paths.ts';
import { isInitialized } from '../core/trust.ts';
import { openRuntime } from '../runtime.ts';
import { ReadTracker } from './dedup.ts';
import { recordReadPayload } from './read-hook.ts';

try {
  const raw = await readStdin(4 * 1024 * 1024);
  const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const payload = parsed as Record<string, unknown>;
    const root = process.env.CLAUDE_PROJECT_DIR ?? (typeof payload.cwd === 'string' ? payload.cwd : process.cwd());
    if (isInitialized(projectPaths(root))) {
      const rt = openRuntime({ root });
      try {
        if (rt.config.context.trackReads) recordReadPayload(payload, rt.paths.root, new ReadTracker(rt.db));
      } finally {
        rt.close();
      }
    }
  }
} catch {
  // A hook must never break the session.
}
process.exitCode = 0;
