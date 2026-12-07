import { redact } from '../core/redact.ts';

/**
 * High precision secret detection: known token formats only. The generic `key = value` rule of redact()
 * is left out here because ordinary code (`token: refreshToken`) would trip it and block normal edits.
 */
function containsSecret(text: string): boolean {
  return redact(text).kinds.some((k) => k !== 'assignment');
}

/**
 * Kilamu Code PreToolUse guard (practices 20, 21, 26, 28). Pure and deterministic: it sees one tool
 * call (plus the fingerprints of the previous calls) and returns allow, ask or deny.
 *   deny  catastrophic or secret exposing actions, Kilamu state tampering, a loop of identical calls
 *   ask   destructive but sometimes legitimate actions, and edits that look like weakening tests
 *   allow everything else (the hook prints nothing, so Claude Code's own permissions still apply)
 */
export type GuardDecision = 'allow' | 'ask' | 'deny';
export interface GuardResult {
  decision: GuardDecision;
  rule: string;
  reason: string;
}
export interface GuardContext {
  /** Fingerprints of this session's previous tool calls, oldest first. */
  recent?: string[];
  /** Current content of a project file, or null (used to compare a Write against what it replaces). */
  readFile?: (path: string) => string | null;
}

/** Identical consecutive calls (this one included) that count as a loop. */
export const LOOP_THRESHOLD = 5;

const allow: GuardResult = { decision: 'allow', rule: 'none', reason: '' };
const r = (decision: GuardDecision, rule: string, reason: string): GuardResult => ({ decision, rule, reason });

const SECRET_FILE = /(^|[\s/'"=])(\.env(\.[\w-]+)?|id_(rsa|dsa|ecdsa|ed25519)|[\w.-]+\.pem|[\w.-]+\.key|credentials(\.json)?|\.npmrc|\.pgpass|\.netrc)(?=$|[\s'";|&)])/;
const SAFE_SECRET_FILE = /\.env\.(example|sample|template|dist)\b/;
const REGENERABLE = /^(\.\/)?(node_modules|dist|build|coverage|out|target|\.next|\.turbo|\.cache|__pycache__|\.pytest_cache|\.mypy_cache|tmp)\/?$|^\/tmp\//;
const CATASTROPHIC_TARGET = /^(\/|\/\*|~|~\/|~\/\*|\$HOME|\$\{HOME\}|\$HOME\/\*|\*|\.|\.\/|\.\.|\.\.\/|\/(bin|boot|dev|etc|home|lib|opt|root|sbin|srv|usr|var)\/?)$/;
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/;
const ASSERTION = /\bexpect\s*\(|\bassert\w*\s*[(.]|\.should\b|\bt\.(is|equal|deepEqual|true|false|throws)\s*\(|\bself\.assert\w*\(|\bassert\s/g;
const SKIP_MARKER = /\.(skip|only|todo)\s*\(|\b(xit|xdescribe|xtest)\s*\(|@pytest\.mark\.(skip|xfail)|\bpytest\.skip\(|\bt\.Skip\(|@(Disabled|Ignore)\b|skipIf\s*\(\s*true/g;

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

/** Split a shell command into simple command segments (good enough for policy matching, not a parser). */
function segments(cmd: string): string[] {
  return cmd.split(/\|\||&&|[;|\n]/).map((s) => s.trim()).filter(Boolean);
}

function words(seg: string): string[] {
  return seg.replace(/^(sudo|command|exec|nohup|time)\s+/, '').match(/"[^"]*"|'[^']*'|\S+/g)?.map((w) => w.replace(/^["']|["']$/g, '')) ?? [];
}

function checkRm(w: string[]): GuardResult | null {
  const flags = w.slice(1).filter((x) => x.startsWith('-'));
  const targets = w.slice(1).filter((x) => !x.startsWith('-'));
  const recursive = flags.some((f) => f === '--recursive' || (/^-[a-zA-Z]+$/.test(f) && /[rR]/.test(f)));
  if (!recursive) return null;
  if (targets.some((t) => CATASTROPHIC_TARGET.test(t))) return r('deny', 'rm-catastrophic', `recursive delete of ${targets.join(' ')} would destroy the system, home or whole project`);
  if (targets.length && targets.every((t) => REGENERABLE.test(t))) return null;
  return r('ask', 'rm-recursive', `recursive delete of ${targets.join(' ') || '(no target)'}: confirm it is intended`);
}

function checkGit(w: string[], seg: string): GuardResult | null {
  const sub = w[1];
  if (sub === 'push' && (w.some((x) => /^(-f|--force|--force-with-lease(=.*)?|--mirror|--delete|-d)$/.test(x)) || w.slice(2).some((x) => /^\+|^:/.test(x)))) {
    return r('ask', 'git-force-push', 'force push or remote delete rewrites shared history');
  }
  if (sub === 'reset' && w.includes('--hard')) return r('ask', 'git-reset-hard', 'git reset --hard discards uncommitted work');
  if (sub === 'clean' && w.some((x) => /^-[a-zA-Z]*f/.test(x) || x === '--force')) return r('ask', 'git-clean', 'git clean -f deletes untracked files');
  if (sub === 'branch' && w.some((x) => x === '-D' || (x.startsWith('--delete') && w.includes('--force')))) return r('ask', 'git-branch-delete', 'force deleting a branch can lose commits');
  if ((sub === 'checkout' && w.includes('--')) || (sub === 'restore' && !w.includes('--staged'))) return r('ask', 'git-discard', 'this discards uncommitted changes in the working tree');
  if (sub === 'stash' && /\b(drop|clear)\b/.test(seg)) return r('ask', 'git-stash-drop', 'dropping a stash is not recoverable');
  if (sub === 'filter-branch' || sub === 'filter-repo' || (sub === 'update-ref' && w.includes('-d'))) return r('ask', 'git-history-rewrite', 'rewrites repository history');
  return null;
}

export function evaluateBash(command: string): GuardResult {
  const cmd = command.trim();
  if (/:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/.test(cmd)) return r('deny', 'fork-bomb', 'fork bomb');
  if (containsSecret(cmd)) return r('deny', 'secret-in-command', 'the command contains a secret literal; pass it through an environment variable instead');
  if (/\.kilamu\/(?!cache(\/|\s|$))/.test(cmd) && /\b(sqlite3|rm|mv|cp|tee|truncate|dd)\b|>|\bsed\s+-i/.test(cmd)) {
    return r('deny', 'kilamu-state-tamper', 'Kilamu state is changed only through the kilamu CLI, never directly');
  }
  // The hook profile can switch hooks off, the guard included: only a person may change it.
  if (/\bkilamu\b[^;&|\n]*\bconfig\s+set\b[^;&|\n]*\b(policies\.hookProfile|policies)\b/.test(cmd)) {
    return r('ask', 'hook-profile-change', 'changing policies.hookProfile can switch Kilamu hooks off, including this guard');
  }
  if (/\$\{?[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[A-Z0-9_]*\}?/.test(cmd) && /\b(echo|printf|cat|print)\b/.test(cmd)) {
    return r('deny', 'secret-echo', 'printing a secret environment variable exposes it in the transcript');
  }
  for (const seg of segments(cmd)) {
    const w = words(seg);
    const bin = w[0] ?? '';
    if (/^mkfs(\.|$)/.test(bin) || (bin === 'dd' && w.some((x) => /^of=\/dev\//.test(x))) || /(^|\s)>\s*\/dev\/(sd|nvme|hd|disk)/.test(seg)) {
      return r('deny', 'disk-wipe', 'writes directly to a disk device');
    }
    if ((bin === 'chmod' || bin === 'chown') && w.some((x) => /^-[a-zA-Z]*R/.test(x)) && w.some((x) => CATASTROPHIC_TARGET.test(x))) {
      return r('deny', 'perm-catastrophic', 'recursive permission change on the system or home');
    }
    if (bin === 'rm') {
      const v = checkRm(w);
      if (v) return v;
    }
    if (bin === 'git') {
      const v = checkGit(w, seg);
      if (v) return v;
    }
    if (/^(cat|less|more|head|tail|bat|nl|base64|xxd|strings|scp|rsync)$/.test(bin) && SECRET_FILE.test(seg) && !SAFE_SECRET_FILE.test(seg)) {
      return r('deny', 'secret-file-read', 'reading a secret file exposes credentials in the transcript');
    }
    if ((bin === 'env' || bin === 'printenv') && w.length === 1) return r('ask', 'env-dump', 'dumping the whole environment can expose secrets');
    if (bin === 'terraform' && w[1] === 'destroy') return r('ask', 'infra-destroy', 'terraform destroy deletes infrastructure');
    if (bin === 'kubectl' && w[1] === 'delete') return r('ask', 'infra-destroy', 'kubectl delete removes cluster resources');
  }
  if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/.test(cmd)) return r('ask', 'remote-script', 'pipes a downloaded script into a shell');
  if (/\b(DROP\s+(TABLE|DATABASE|SCHEMA|VIEW|INDEX)|TRUNCATE\s+(TABLE\s+)?\w+|ALTER\s+TABLE\s+\S+\s+DROP)\b/i.test(cmd) || /\bDELETE\s+FROM\s+[\w."]+\s*(;|"|'|$)/i.test(cmd)) {
    return r('ask', 'destructive-sql', 'destructive SQL (DROP, TRUNCATE, or DELETE without WHERE)');
  }
  return allow;
}

/** Edits that remove assertions or add skip/only markers to a test file. */
export function weakensTest(oldText: string, newText: string): string | null {
  const lost = count(oldText, ASSERTION) - count(newText, ASSERTION);
  const skips = count(newText, SKIP_MARKER) - count(oldText, SKIP_MARKER);
  if (skips > 0) return `adds ${skips} skip/only marker(s)`;
  if (lost > 0) return `removes ${lost} assertion(s)`;
  return null;
}

function editPairs(tool: string, input: Record<string, unknown>, ctx: GuardContext, path: string): Array<[string, string]> {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  if (tool === 'Edit') return [[s(input.old_string), s(input.new_string)]];
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) return input.edits.map((e) => [s((e as Record<string, unknown>).old_string), s((e as Record<string, unknown>).new_string)]);
  if (tool === 'Write') return [[ctx.readFile?.(path) ?? '', s(input.content)]];
  if (tool === 'NotebookEdit') return [['', s(input.new_source)]];
  return [];
}

export function evaluateFileTool(tool: string, input: Record<string, unknown>, relPath: string, ctx: GuardContext = {}): GuardResult {
  const path = relPath.replace(/\\/g, '/');
  if (tool === 'Read') {
    if (SECRET_FILE.test(`/${path}`) && !SAFE_SECRET_FILE.test(path)) return r('deny', 'secret-file-read', `reading ${path} would put credentials into the conversation`);
    return allow;
  }
  if (/(^|\/)\.kilamu\/(?!cache(\/|$))/.test(path)) return r('deny', 'kilamu-state-tamper', 'Kilamu state is changed only through the kilamu CLI, never directly');
  const pairs = editPairs(tool, input, ctx, path);
  const added = pairs.map(([, n]) => n).join('\n');
  const isTest = TEST_PATH.test(path);
  if (containsSecret(added) && !SAFE_SECRET_FILE.test(path)) {
    return isTest
      ? r('ask', 'secret-in-test', `${path}: the new content looks like a real secret; confirm it is a fake fixture`)
      : r('deny', 'secret-in-file', `${path}: writing a secret literal into a file; use an environment variable`);
  }
  if (isTest) {
    for (const [o, n] of pairs) {
      const why = weakensTest(o, n);
      if (why) return r('ask', 'test-weakening', `${path}: the edit ${why}. Tests must not be weakened to make checks pass`);
    }
  }
  return allow;
}

/** Stable fingerprint of a call, for loop detection. */
export function fingerprint(tool: string, input: unknown): string {
  return `${tool}:${JSON.stringify(input ?? {})}`;
}

export function detectLoop(recent: string[], current: string, threshold = LOOP_THRESHOLD): boolean {
  let n = 1;
  for (let i = recent.length - 1; i >= 0 && recent[i] === current; i--) n++;
  return n >= threshold;
}

export function evaluate(tool: string, input: Record<string, unknown>, relPath: string | null, ctx: GuardContext = {}): GuardResult {
  if (detectLoop(ctx.recent ?? [], fingerprint(tool, input))) {
    return r('deny', 'loop', `the same ${tool} call was repeated ${LOOP_THRESHOLD} times in a row with nothing in between: change approach, or stop and report`);
  }
  if (tool === 'Bash') return evaluateBash(typeof input.command === 'string' ? input.command : '');
  if (relPath !== null && ['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool)) return evaluateFileTool(tool, input, relPath, ctx);
  return allow;
}
