/**
 * Entry point for the opt-in adopted PreToolUse checks (hooks/adopted-pretool.sh). Same contract as every
 * Kilamu hook: no-op unless the project was initialised by `kilamu init` for this user and the project
 * config sets adopted.enabled; prints a decision only for ask or deny. Any failure is logged to
 * <data dir>/state/logs/hook-errors.log and the hook exits 0 (fail open). It never weakens the main guard:
 * both hooks run, and Claude Code applies the strictest decision.
 */
import { readStdin } from '../cli/args.ts';
import { loadConfig } from '../core/config.ts';
import { projectPaths } from '../core/paths.ts';
import { isInitialized } from '../core/trust.ts';
import { ADOPTED_CHECKS } from './checks.ts';
import { decide, resolveSettings } from './flags.ts';
import { logHookError } from './hook-errors.ts';

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const paths = projectPaths(root);
try {
  if (isInitialized(paths)) {
    const raw = await readStdin(4 * 1024 * 1024);
    const payload = (raw.trim() ? JSON.parse(raw) : {}) as Record<string, unknown>;
    const tool = typeof payload.tool_name === 'string' ? payload.tool_name : '';
    const input = (typeof payload.tool_input === 'object' && payload.tool_input !== null ? payload.tool_input : {}) as Record<string, unknown>;
    const settings = resolveSettings(loadConfig(paths).adopted);
    const result = tool && settings.enabled ? decide(ADOPTED_CHECKS, tool, input, { root }, settings) : null;
    if (result) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: result.decision, permissionDecisionReason: `[Kilamu adopted: ${result.rule}] ${result.reason}` },
      }));
    }
  }
} catch (e) {
  logHookError(paths.stateDir, 'adopted-pretool', e);
}
process.exit(0);
