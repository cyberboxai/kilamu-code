/**
 * Slim entry point for the PreToolUse guard (hooks/guard.sh). It runs in every project: the decision depends
 * only on the tool call (and, for Write, the file it replaces), so no project state is needed. Loop detection
 * keeps per-session state in the data dir and so runs only where `kilamu init` created a trusted one; an
 * untrusted data dir (for example one that arrived with a clone) is never read or written. Internal failures
 * exit 0 so Kilamu can never break a session. It prints a decision only for ask or deny; allow prints nothing, so
 * Claude Code's own permission rules still apply. KILAMU_GUARD=off disables it.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { evaluate, fingerprint } from './guard.ts';

const KEEP = 20;
const MAX_STDIN = 4 * 1024 * 1024;

/**
 * Start-up matters here: this runs before every Bash, Edit and Write call. Most projects have no Kilamu state, so
 * the trust modules (and node:crypto, node:util behind them) load only when a trust token exists. A missing token
 * already means untrusted (core/trust.ts), so this shortcut changes no decision. The data dir rule mirrors
 * projectPaths() in core/paths.ts; a test pins the two together.
 */
async function isTrustedProject(root: string): Promise<{ trusted: boolean; cacheDir: string; guardOn: boolean }> {
  const dataDir = process.env.KILAMU_DATA_DIR ? resolve(process.env.KILAMU_DATA_DIR) : join(root, '.kilamu');
  if (!existsSync(join(dataDir, '.trust-token'))) return { trusted: false, cacheDir: join(dataDir, 'cache'), guardOn: true };
  const [{ projectPaths }, { isInitialized }, { hookProfileAllows }] = await Promise.all([
    import('../core/paths.ts'), import('../core/trust.ts'), import('../cli/hook-gate.ts'),
  ]);
  const paths = projectPaths(root);
  const trusted = isInitialized(paths);
  // The hook profile can switch the guard off (policies.hookProfile = none), but only in a project this user
  // initialised: an untrusted config.json, for example one committed to a cloned repository, is ignored.
  return { trusted, cacheDir: paths.cacheDir, guardOn: !trusted || hookProfileAllows(paths.dataDir, 'guard') };
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).length;
    if (size > MAX_STDIN) throw new Error('stdin too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

try {
  const raw = await readStdin();
  const payload = (raw.trim() ? JSON.parse(raw) : {}) as Record<string, unknown>;
  const root = process.env.CLAUDE_PROJECT_DIR ?? (typeof payload.cwd === 'string' ? payload.cwd : process.cwd());
  const tool = typeof payload.tool_name === 'string' ? payload.tool_name : '';
  const input = (typeof payload.tool_input === 'object' && payload.tool_input !== null ? payload.tool_input : {}) as Record<string, unknown>;
  if (process.env.KILAMU_GUARD !== 'off' && tool) {
    const { trusted, cacheDir, guardOn } = await isTrustedProject(root);
    if (!guardOn) process.exit(0);
    const sid = typeof payload.session_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(payload.session_id) ? payload.session_id : 'default';
    const stateFile = trusted ? join(cacheDir, `guard-${sid}.json`) : null;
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
