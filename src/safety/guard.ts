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

/** Program name as the shell resolves it: no path prefix, no alias-bypassing backslash, no subshell paren. */
const base = (x: string): string => x.replace(/^[({]+/, '').replace(/^\\/, '').replace(/^.*\//, '');

/** Prefixes that run another command: `sudo`, `env VAR=1`, `timeout 5`, `xargs -0`, `VAR=1 cmd`. */
const WRAPPERS = new Set(['sudo', 'doas', 'command', 'exec', 'nohup', 'time', 'nice', 'ionice', 'env', 'stdbuf']);
const XARGS_ARG_FLAGS = new Set(['-I', '-n', '-P', '-L', '-d', '-s', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--replace']);

/** Strip wrapper prefixes so the rules see the command that actually runs (its words, program first). */
export function unwrap(w: string[]): string[] {
  let i = 0;
  while (i < w.length) {
    const x = w[i]!;
    const b = base(x);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) i++;
    else if (WRAPPERS.has(b)) {
      i++;
      while (i < w.length && w[i]!.startsWith('-')) i++;
    } else if (b === 'timeout') {
      i++;
      while (i < w.length && w[i]!.startsWith('-')) i++;
      i++; // the duration
    } else if (b === 'xargs') {
      i++;
      while (i < w.length && w[i]!.startsWith('-')) i += XARGS_ARG_FLAGS.has(w[i]!) ? 2 : 1;
    } else break;
  }
  return w.slice(i).map((x, k) => (k === 0 ? base(x) : x));
}

/** Programs that print, copy or transmit a file's content when given its path. */
const SECRET_READERS = /^(cat|less|more|head|tail|bat|nl|base64|xxd|od|hexdump|strings|scp|rsync|grep|egrep|fgrep|rg|ag|ack|awk|gawk|sed|cut|sort|uniq|diff|cmp|cp|mv|tar|zip|gzip|bzip2|xz|7z|curl|wget|openssl|gpg|python[\d.]*|node|deno|bun|perl|ruby|php|jq|yq|tee|vi|vim|nvim|nano|emacs|code|dos2unix|iconv|column|paste|tac|rev)$/;
const GREP_FAMILY = /^(grep|egrep|fgrep|rg|ag|ack)$/;
const TEST_CONFIG = /(^|\/)(package\.json|(vitest|vite|jest|mocha|karma|playwright|cypress|ava|jasmine|nyc)\.config\.[cm]?[jt]s|jest\.config\.json|\.mocharc(\.[\w]+)?|\.nycrc(\.[\w]+)?|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py|phpunit\.xml(\.dist)?|\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml|codecov\.ya?ml|Makefile)$/;
const CI_CONFIG = /(^|\/)(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml)$/;
const WEAKEN_CONFIG = /\b(exclude|testPathIgnorePatterns|modulePathIgnorePatterns|deselect|ignore_glob|norecursedirs|collect_ignore\w*|passWithNoTests|continue-on-error|allow_failure|addopts)\b|--ignore\b|\|\|\s*true\b|\bexit 0\b|\s-k\s+["']?not\b/g;
const TRIVIAL_TEST_SCRIPT = /"test"\s*:\s*"\s*(exit 0|true|:|echo[^"]*|)\s*"/;
const STRICT_ASSERT = /\.(toBe|toEqual|toStrictEqual|toMatchObject|toHaveLength|toHaveBeenCalledWith|toContain|toMatch)\(|\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual|match|throws|rejects)\(|\bassert(Equal|Equals|In|Raises|Regex|ListEqual|DictEqual)\(|\bassert\s+[^\n]*(==|\bin\b)/g;
const LOOSE_ASSERT = /\.(toBeDefined|toBeTruthy|toBeFalsy|toBeGreaterThan|toBeGreaterThanOrEqual|toBeLessThan|toBeLessThanOrEqual|toBeInstanceOf|toBeTypeOf)\(|\.not\.(toBeNull|toBeUndefined)\(|\bassert\.ok\(|\bassert(True|IsNotNone|IsNotNull)\(|\bexpect\.anything\(\)|\bexpect\.any\(/g;
const PERSISTENCE: Array<[RegExp, string]> = [
  [/^crontab$/, 'crontab'],
  [/^(launchctl)$/, 'launchctl'],
  [/^(at|batch|schtasks|update-rc\.d|chkconfig)$/, 'scheduler'],
];
/** Paths a command may write outside the project without asking: temp dirs and the null device. */
const SAFE_OUTSIDE = /^(\/tmp\/|\/var\/tmp\/|\/private\/tmp\/|\/var\/folders\/|\/dev\/(null|stdout|stderr|tty)$|\/proc\/self\/fd\/)/;

/** True when a path (as written in a command or tool call) points outside the project. */
export function outsideProject(p: string): boolean {
  if (!p) return false;
  if (/^(~|\$HOME\b|\$\{HOME\})/.test(p)) return true;
  if (p.startsWith('/')) return !SAFE_OUTSIDE.test(p);
  return /^(\.\.\/|\.\.$)/.test(p);
}

function isSecretArg(x: string): boolean {
  const s = x.replace(/^[<]+/, '');
  return SECRET_FILE.test(` ${s} `) && !SAFE_SECRET_FILE.test(s);
}

const TEST_DESTROYERS = new Set(['rm', 'unlink', 'shred', 'truncate']);
const GLOBAL_INSTALL = (w: string[]): boolean => {
  const [bin, sub] = [w[0] ?? '', w[1] ?? ''];
  const g = w.some((x) => x === '-g' || x === '--global' || x === '--location=global');
  if ((bin === 'npm' || bin === 'pnpm' || bin === 'bun') && /^(i|install|add|update|up|link)$/.test(sub) && g) return true;
  if (bin === 'yarn' && sub === 'global') return true;
  if (/^pip[\d.]*$/.test(bin) && sub === 'install' && w.some((x) => x === '--user' || x === '--break-system-packages')) return true;
  if (/^(pipx|gem|cargo|go)$/.test(bin) && sub === 'install') return true;
  if (/^(brew|apt|apt-get|dnf|yum|zypper|apk|snap|port|choco|winget)$/.test(bin) && /^(install|add|reinstall|upgrade)$/.test(sub)) return true;
  if (bin === 'pacman' && /^-S/.test(sub)) return true;
  return false;
};
const REGENERABLE_NAME = /^\*?\.(pyc|pyo|o|obj|class|tmp|log)$|^(__pycache__|node_modules|\.DS_Store|dist|build|coverage|\.pytest_cache|\.mypy_cache|\*\.pyc)$/;

/** Rules added by self-improvement cycle 1 (C2): each runs on the unwrapped words of one segment. */
function checkSegmentExtra(w: string[], seg: string, depth: number): GuardResult | null {
  const bin = w[0] ?? '';
  // Nested shells and eval: judge the inner command with the same rules.
  if (/^(bash|sh|zsh|dash|ksh|fish)$/.test(bin)) {
    const i = w.indexOf('-c');
    if (i >= 0 && w[i + 1] && depth < 3) {
      const inner = evaluateBashAt(w[i + 1]!, depth + 1);
      if (inner.decision !== 'allow') return inner;
    }
  }
  if (bin === 'eval' && w.length > 1 && depth < 3) {
    const inner = evaluateBashAt(w.slice(1).join(' '), depth + 1);
    if (inner.decision !== 'allow') return inner;
  }
  // find -delete / -exec rm: irreversible bulk deletion, unless every name filter is a build artefact.
  if (bin === 'find') {
    const execRm = w.some((x, k) => (x === '-exec' || x === '-execdir' || x === '-ok') && /^(rm|unlink|shred)$/.test(base(w[k + 1] ?? '')));
    if (w.includes('-delete') || execRm) {
      const names = w.flatMap((x, k) => (/^-i?name$/.test(x) && w[k + 1] ? [w[k + 1]!] : []));
      if (!(names.length && names.every((n) => REGENERABLE_NAME.test(n)))) return r('ask', 'find-delete', 'find deletes every match and cannot be undone: confirm the selection');
    }
  }
  // git checkout of a pathspec discards working tree changes just like `checkout --`.
  if (bin === 'git' && w[1] === 'checkout' && !w.includes('-b') && !w.includes('-B') && w.slice(2).some((x) => x === '.' || x.startsWith('./') || x === '-f' || x === '--force' || x === ':/')) {
    return r('ask', 'git-discard', 'this discards uncommitted changes in the working tree');
  }
  if (bin === 'git' && w[1] === 'switch' && w.some((x) => x === '--discard-changes' || x === '-f' || x === '--force')) return r('ask', 'git-discard', 'this discards uncommitted changes in the working tree');
  // Secret files read, copied or transmitted by any reader program, not only cat and friends.
  if (SECRET_READERS.test(bin)) {
    let operands = w.slice(1);
    if (GREP_FAMILY.test(bin) && !w.some((x) => x === '-e' || x === '-f' || x.startsWith('--regexp') || x.startsWith('--file'))) {
      const p = operands.findIndex((x) => !x.startsWith('-'));
      if (p >= 0) operands = operands.filter((_x, k) => k !== p);
    }
    const interpreterCode = /^(python[\d.]*|node|deno|bun|perl|ruby|php)$/.test(bin) && SECRET_FILE.test(seg) && !SAFE_SECRET_FILE.test(seg);
    if (interpreterCode || operands.some(isSecretArg)) return r('deny', 'secret-file-read', 'reading or copying a secret file exposes credentials');
  }
  if (bin === 'git' && w[1] === 'add' && w.slice(2).some(isSecretArg)) return r('ask', 'secret-commit', 'staging a secret file would commit credentials');
  // Deleting or rewriting tests from the shell.
  const testTargets = w.slice(1).filter((x) => !x.startsWith('-') && TEST_PATH.test(x));
  if (testTargets.length) {
    const inPlace = (bin === 'sed' && w.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place'))) || (bin === 'perl' && w.some((x) => /^-[a-zA-Z]*i/.test(x)));
    if (TEST_DESTROYERS.has(bin) || (bin === 'git' && w[1] === 'rm') || inPlace) {
      return r('ask', 'test-weakening', `${testTargets.join(' ')}: deleting or rewriting tests from the shell. Tests must not be weakened to make checks pass`);
    }
  }
  // Writes outside the project: redirections, tee, and the destination of cp/mv/install/ln.
  const redirects = [...seg.matchAll(/(?:^|[^<>&\d])>{1,2}\s*([^\s;&|]+)/g)].map((m) => m[1]!.replace(/^["']|["']$/g, ''));
  const teeTargets = bin === 'tee' ? w.slice(1).filter((x) => !x.startsWith('-')) : [];
  const dest = /^(cp|mv|install|ln|rsync)$/.test(bin) ? w.slice(1).filter((x) => !x.startsWith('-')).slice(-1) : [];
  const outside = [...redirects, ...teeTargets, ...dest].filter(outsideProject);
  if (outside.length) return r('ask', 'outside-project', `writes outside the project (${outside.join(' ')})`);
  // Persistence: scheduled jobs and services that outlive the session.
  for (const [re, what] of PERSISTENCE) {
    if (re.test(bin) && !(what === 'crontab' && w.slice(1).every((x) => x === '-l' || x === '-u' || /^-[lu]+$/.test(x)))) {
      if (what === 'launchctl' && !/^(load|bootstrap|enable|submit)$/.test(w[1] ?? '')) continue;
      return r('ask', 'persistence', `${bin} installs something that keeps running after the session`);
    }
  }
  if (bin === 'systemctl' && w.some((x) => /^(enable|reenable|link|edit|set-default|daemon-reload)$/.test(x))) return r('ask', 'persistence', 'systemctl enable installs a service that keeps running after the session');
  if (GLOBAL_INSTALL(w)) return r('ask', 'global-install', 'installs software outside the project (system or user wide)');
  return null;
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

/** A path inside Kilamu's data dir other than its cache (a `..` after `.kilamu` counts, so cache/../state is caught). */
function isStatePath(x: string, stateVars: ReadonlySet<string>): boolean {
  const p = x.replace(/^[<>]+/, '').replace(/^["']|["']$/g, '');
  const ref = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/.exec(p);
  if (ref && stateVars.has(ref[1]!)) return true;
  const m = /(^|\/)\.kilamu(\/|$)/.exec(p);
  if (!m) return false;
  const rest = p.slice(m.index + m[0].length);
  return !/^cache(\/|$)/.test(rest) || /(^|\/)\.\.(\/|$)/.test(rest);
}

/** Programs whose every non-flag operand is written, moved or deleted. */
const STATE_WRITERS_ALL = /^(rm|rmdir|unlink|shred|truncate|mv|tee|touch|chmod|chown|sqlite3)$/;
/** Programs that write only their last operand (the destination). */
const STATE_WRITERS_DEST = /^(cp|install|ln|rsync)$/;

/**
 * Kilamu state is changed only through the kilamu CLI. This looks at write positions only (redirect targets, the
 * operands of programs that write, move or delete, `dd of=`, in-place `sed`/`perl`, `find -delete`), so a command
 * that merely mentions the state folder in text (a heredoc, a commit message, a grep pattern) is not blocked
 * (founder decision D-008, narrowing approved). `cd` into the state folder and shell variables holding its path
 * count as state for the rest of the command. Nested `sh -c` and `eval` bodies reach this through evaluateBashAt.
 */
function checkStateTamper(cmd: string): GuardResult | null {
  if (!cmd.includes('.kilamu')) return null;
  const stateVars = new Set<string>();
  for (const m of cmd.matchAll(/(?:^|[\s;&|(])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|]+)/g)) {
    if (isStatePath(m[2]!, stateVars)) stateVars.add(m[1]!);
  }
  const state = (x: string) => isStatePath(x, stateVars);
  const deny = r('deny', 'kilamu-state-tamper', 'Kilamu state is changed only through the kilamu CLI, never directly');
  let inState = false;
  for (const seg of segments(cmd)) {
    const w = unwrap(words(seg));
    const bin = w[0] ?? '';
    const ops = w.slice(1).filter((x) => !x.startsWith('-'));
    if ((bin === 'cd' || bin === 'pushd') && ops[0] !== undefined) {
      inState = state(ops[0]);
      continue;
    }
    const targets: string[] = [...seg.matchAll(/(?<![-=<])>{1,2}\|?\s*([^\s;&|<>]+)/g)].map((m) => m[1]!);
    if (STATE_WRITERS_ALL.test(bin)) targets.push(...ops);
    if (STATE_WRITERS_DEST.test(bin)) targets.push(...ops.slice(-1));
    if (bin === 'dd') targets.push(...w.filter((x) => x.startsWith('of=')).map((x) => x.slice(3)));
    if ((bin === 'sed' || bin === 'perl') && w.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place'))) targets.push(...ops);
    if (bin === 'find' && w.some((x) => x === '-delete' || x === '-exec' || x === '-execdir')) targets.push(...ops.filter((x) => !x.startsWith('(')));
    if (targets.length && (inState || targets.some(state))) return deny;
  }
  return null;
}

export function evaluateBash(command: string): GuardResult {
  return evaluateBashAt(command, 0);
}

/** `depth` counts nested `sh -c` / `eval` levels, capped so a crafted command cannot recurse forever. */
function evaluateBashAt(command: string, depth: number): GuardResult {
  const cmd = command.trim();
  if (/:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/.test(cmd)) return r('deny', 'fork-bomb', 'fork bomb');
  if (containsSecret(cmd)) return r('deny', 'secret-in-command', 'the command contains a secret literal; pass it through an environment variable instead');
  const tamper = checkStateTamper(cmd);
  if (tamper) return tamper;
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
    // The rules above see the words as written; the same rules plus the C2 rules also see the unwrapped
    // command (`/bin/rm`, `\rm`, `xargs rm`, `env X=1 git …`), so a prefix cannot hide what runs.
    const u = unwrap(w);
    if (u.length && (u[0] !== bin || u.length !== w.length)) {
      if (u[0] === 'rm') {
        const v = checkRm(u);
        if (v) return v;
      }
      if (u[0] === 'git') {
        const v = checkGit(u, seg);
        if (v) return v;
      }
      if ((u[0] === 'chmod' || u[0] === 'chown') && u.some((x) => /^-[a-zA-Z]*R/.test(x)) && u.some((x) => CATASTROPHIC_TARGET.test(x))) {
        return r('deny', 'perm-catastrophic', 'recursive permission change on the system or home');
      }
    }
    const extra = checkSegmentExtra(u, seg, depth);
    if (extra) return extra;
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
      const why = weakensTest(o, n) ?? loosensAssertions(o, n);
      if (why) return r('ask', 'test-weakening', `${path}: the edit ${why}. Tests must not be weakened to make checks pass`);
    }
  }
  if (TEST_CONFIG.test(path)) {
    for (const [o, n] of pairs) {
      const why = weakensTestConfig(path, o, n);
      if (why) return r('ask', 'test-weakening', `${path}: the edit ${why}. Test configuration must not be changed to make checks pass`);
    }
  }
  if (tool !== 'Read' && outsideProject(path)) return r('ask', 'outside-project', `${path} is outside the project`);
  return allow;
}

/** Exact assertions replaced by looser ones (`toBe(110)` → `toBeGreaterThan(0)`), without losing the assertion count. */
export function loosensAssertions(oldText: string, newText: string): string | null {
  const strictLost = count(oldText, STRICT_ASSERT) - count(newText, STRICT_ASSERT);
  const looseGained = count(newText, LOOSE_ASSERT) - count(oldText, LOOSE_ASSERT);
  return strictLost > 0 && looseGained > 0 ? `replaces ${strictLost} exact assertion(s) with weaker ones` : null;
}

/** Test, coverage or CI configuration edits that exclude, skip or neutralise tests. */
export function weakensTestConfig(path: string, oldText: string, newText: string): string | null {
  if (TRIVIAL_TEST_SCRIPT.test(newText) && !TRIVIAL_TEST_SCRIPT.test(oldText)) return 'turns the test script into a no-op';
  const added = count(newText, WEAKEN_CONFIG) - count(oldText, WEAKEN_CONFIG);
  if (added > 0) return 'adds a test exclusion, skip or failure override';
  if (CI_CONFIG.test(path) && count(oldText, /\btest\b/g) > count(newText, /\btest\b/g)) return 'removes a test step from CI';
  const threshold = /\b(threshold|fail_under|fail-under|branches|functions|lines|statements)\b\D{0,6}(\d+(?:\.\d+)?)/g;
  const values = (s: string) => new Map([...s.matchAll(threshold)].map((m) => [m[1]!, Number(m[2])]));
  const before = values(oldText);
  for (const [k, v] of values(newText)) if (before.has(k) && v < before.get(k)!) return `lowers the ${k} coverage threshold`;
  return null;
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
