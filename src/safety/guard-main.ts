/**
 * Slim entry point for the PreToolUse guard (hooks/guard.sh). It runs in every project: the decision depends
 * only on the tool call (and, for Write, the file it replaces), so no project state is needed. Loop detection
 * keeps per-session state in the data dir and so runs only where `kilamu init` created a trusted one; an
 * untrusted data dir (for example one that arrived with a clone) is never read or written. Internal failures
 * exit 0 so Kilamu can never break a session. It prints a decision only for ask or deny; allow prints nothing, so
 * Claude Code's own permission rules still apply. KILAMU_GUARD=off disables it.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { readStdin } from '../cli/args.ts';
import { projectPaths } from '../core/paths.ts';
import { isInitialized } from '../core/trust.ts';
import { evaluate, fingerprint } from './guard.ts';

const KEEP = 20;

try {
  const raw = await readStdin(4 * 1024 * 1024);
  const payload = (raw.trim() ? JSON.parse(raw) : {}) as Record<string, unknown>;
  const root = process.env.CLAUDE_PROJECT_DIR ?? (typeof payload.cwd === 'string' ? payload.cwd : process.cwd());
  const paths = projectPaths(root);
  const tool = typeof payload.tool_name === 'string' ? payload.tool_name : '';
  const input = (typeof payload.tool_input === 'object' && payload.tool_input !== null ? payload.tool_input : {}) as Record<string, unknown>;
  if (process.env.KILAMU_GUARD !== 'off' && tool) {
    const trusted = isInitialized(paths);
    const sid = typeof payload.session_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(payload.session_id) ? payload.session_id : 'default';
    const stateFile = trusted ? join(paths.cacheDir, `guard-${sid}.json`) : null;
    let recent: string[] = [];
    try {
      if (stateFile && existsSync(stateFile)) recent = (JSON.parse(readFileSync(stateFile, 'utf8')) as string[]).slice(-KEEP);
    } catch {
      recent = [];
    }
    const filePath = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null;
    const rel = filePath === null ? null : isAbsolute(filePath) && !relative(root, filePath).startsWith('..') ? relative(root, filePath) : filePath;
    const readFile = (p: string): string | null => {
      try {
        return readFileSync(isAbsolute(p) ? p : join(root, p), 'utf8');
      } catch {
        return null;
      }
    };
    const result = evaluate(tool, input, rel, { recent, readFile });
    const fp = fingerprint(tool, input);
    try {
      if (stateFile) writeFileSync(stateFile, JSON.stringify([...recent, fp].slice(-KEEP)), { mode: 0o600 });
    } catch {
      // best effort: without state, loop detection simply starts over
    }
    if (result.decision !== 'allow') {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: result.decision, permissionDecisionReason: `[Kilamu guard: ${result.rule}] ${result.reason}` },
      }));
    }
  }
} catch {
  // never break a session
}
process.exit(0);
