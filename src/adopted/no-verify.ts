/**
 * Git hook bypass check. Idea from ecc (https://github.com/affaan-m/ecc, scripts/hooks/block-no-verify.js,
 * MIT, Copyright (c) 2026 Affaan Mustafa); no code was copied: the source is a 1516 line static shell model,
 * this is a small word-level reimplementation. See ADOPTION.md row A3.
 *
 * Skipping pre-commit, commit-msg and pre-push hooks silently skips the project's own checks. Asks before:
 * `--no-verify` on any git subcommand, `git commit -n` (also inside short option clusters such as `-an`),
 * `git -c core.hooksPath=...` or `--config-env=core.hooksPath=...`, setting core.hooksPath with `git config`,
 * and `HUSKY=0`. Not covered (documented limits): option abbreviations such as `--no-verif`, commands built
 * at run time (variables, substitutions, eval, `sh -c` bodies).
 */
import type { AdoptedCheck, CheckResult } from './flags.ts';

const WRAPPERS = new Set(['sudo', 'doas', 'command', 'exec', 'nohup', 'time', 'env', 'nice']);
/** git commit short options whose argument follows (attached or as the next word). */
const COMMIT_ARG_OPTS = new Set(['m', 'F', 'C', 'c', 't']);
/** git commit short options with an optional attached argument: the rest of the cluster belongs to them. */
const COMMIT_OPTIONAL_ARG = new Set(['u', 'S']);
const HOOKS_KEY = /^core\.hookspath$/i;

function segments(cmd: string): string[] {
  return cmd.split(/\|\||&&|[;|&\n]/).map((s) => s.trim()).filter(Boolean);
}

function words(seg: string): string[] {
  return seg.match(/"[^"]*"|'[^']*'|\S+/g)?.map((w) => w.replace(/^["']|["']$/g, '')) ?? [];
}

const base = (w: string) => w.replace(/^.*\//, '');

function commitShortN(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') return false;
    if (!/^-[^-]/.test(a)) continue;
    for (let j = 1; j < a.length; j++) {
      const ch = a[j]!;
      if (ch === 'n') return true;
      if (COMMIT_OPTIONAL_ARG.has(ch)) break;
      if (COMMIT_ARG_OPTS.has(ch)) {
        if (j === a.length - 1) i++; // the argument is the next word
        break;
      }
    }
  }
  return false;
}

function checkGit(w: string[]): string | null {
  let i = 1;
  for (; i < w.length && w[i]!.startsWith('-'); i++) {
    const a = w[i]!;
    if (a === '-c' || a === '--config-env') {
      const kv = w[++i] ?? '';
      if (HOOKS_KEY.test(kv.split('=')[0]!)) return 'overrides core.hooksPath';
    } else if (/^-c./.test(a) || a.startsWith('--config-env=')) {
      const kv = a.startsWith('-c') ? a.slice(2) : a.slice('--config-env='.length);
      if (HOOKS_KEY.test(kv.split('=')[0]!)) return 'overrides core.hooksPath';
    } else if (a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') {
      i++;
    }
  }
  const sub = w[i];
  const args = w.slice(i + 1);
  if (!sub) return null;
  if (args.includes('--no-verify')) return `git ${sub} --no-verify skips the repository's git hooks`;
  if (sub === 'commit' && commitShortN(args)) return 'git commit -n skips the pre-commit and commit-msg hooks';
  if (sub === 'config') {
    const k = args.findIndex((a) => HOOKS_KEY.test(a));
    const getting = args.some((a) => /^--(get|get-all|get-regexp|list|unset|unset-all)$/.test(a));
    if (k >= 0 && !getting && args.slice(k + 1).some((a) => !a.startsWith('-'))) return 'setting core.hooksPath can disable the git hooks';
  }
  return null;
}

export function checkNoVerify(tool: string, input: Record<string, unknown>): CheckResult | null {
  if (tool !== 'Bash' || typeof input.command !== 'string') return null;
  for (const seg of segments(input.command)) {
    let w = words(seg);
    if (w.some((x) => /^HUSKY=0$/.test(x))) return { decision: 'ask', rule: 'git-hook-bypass', reason: 'HUSKY=0 skips the git hooks' };
    while (w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!) || WRAPPERS.has(base(w[0]!)))) w = w.slice(1);
    if (w.length && base(w[0]!) === 'git') {
      const why = checkGit(w);
      if (why) return { decision: 'ask', rule: 'git-hook-bypass', reason: `${why}; run the hooks, or confirm the bypass is intended` };
    }
  }
  return null;
}

export const noVerify: AdoptedCheck = { id: 'no-verify', run: (tool, input) => checkNoVerify(tool, input) };
