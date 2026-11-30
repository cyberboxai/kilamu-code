/**
 * Claude Code statusline input → typed, validated fields (docs/STATUSLINE_DATA_SOURCES.md).
 *
 * Field names follow code.claude.com/docs/en/statusline (checked 2026-11-30 against Claude Code
 * 2.1.332). Every field is optional: absent, null, mistyped or out-of-range values become null, and the
 * HUD then hides the segment instead of guessing. Strings are stripped of control characters, because
 * a repository or session name is untrusted text that ends up on the user's terminal.
 */

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/** Control-free, single-line, bounded text from an untrusted field; null when empty. */
export function text(v: unknown, max = 120): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export interface UsageWindow {
  /** Consumed share of the window, 0..100 (spend limits may exceed 100). */
  usedPct: number;
  /** Reset time, epoch milliseconds (the payload sends epoch seconds). */
  resetsAt: number | null;
}

export interface NativeStatus {
  claudeVersion: string | null;
  sessionId: string | null;
  sessionName: string | null;
  model: { id: string | null; name: string | null };
  effort: EffortLevel | null;
  thinking: boolean | null;
  fastMode: boolean | null;
  context: {
    usedPct: number | null;
    remainingPct: number | null;
    size: number | null;
    /** Tokens in the latest request's context: input + cache creation + cache read (what used_percentage is computed from). */
    usedTokens: number | null;
    input: number | null;
    output: number | null;
    cacheRead: number | null;
    cacheWrite: number | null;
    totalInput: number | null;
    totalOutput: number | null;
  };
  limits: { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null; spend: (UsageWindow & { usedUsd: number | null; limitUsd: number | null; period: string | null }) | null };
  cost: { usd: number | null; durationMs: number | null; apiDurationMs: number | null; linesAdded: number | null; linesRemoved: number | null };
  cache: { hitRatio: number | null; warm: boolean | null; ttl: string | null; expiresAt: number | null } | null;
  workspace: {
    projectDir: string | null;
    currentDir: string | null;
    repoOwner: string | null;
    repoName: string | null;
    /** Set in a linked git worktree. */
    gitWorktree: string | null;
    worktreeName: string | null;
    worktreeBranch: string | null;
  };
  outputStyle: string | null;
  vimMode: string | null;
  agentName: string | null;
  pr: { number: number; reviewState: string | null } | null;
}

function window(v: unknown, maxPct = 100): UsageWindow | null {
  const w = obj(v);
  const usedPct = num(w.used_percentage, 0, maxPct);
  if (usedPct === null) return null;
  const resets = num(w.resets_at);
  return { usedPct, resetsAt: resets === null ? null : resets * 1000 };
}

/** Parse a statusline payload. Never throws; an unusable payload yields an all-null status. */
export function parseNative(payload: unknown): NativeStatus {
  const p = obj(payload);
  const model = obj(p.model);
  const ctx = obj(p.context_window);
  const cur = obj(ctx.current_usage);
  const limits = obj(p.rate_limits);
  const spend = obj(limits.spend_limit);
  const cost = obj(p.cost);
  const ws = obj(p.workspace);
  const repo = obj(ws.repo);
  const wt = obj(p.worktree);
  const pc = p.prompt_cache === undefined || p.prompt_cache === null ? null : obj(p.prompt_cache);
  const pr = obj(p.pr);
  const effort = obj(p.effort).level;
  const input = num(cur.input_tokens);
  const cacheWrite = num(cur.cache_creation_input_tokens);
  const cacheRead = num(cur.cache_read_input_tokens);
  const usedTokens = input === null && cacheWrite === null && cacheRead === null ? null : (input ?? 0) + (cacheWrite ?? 0) + (cacheRead ?? 0);
  const spendWindow = window(spend, 10_000);
  const prNumber = num(pr.number, 1);
  return {
    claudeVersion: text(p.version, 32),
    sessionId: text(p.session_id, 128),
    sessionName: text(p.session_name, 80),
    model: { id: text(model.id, 80), name: text(model.display_name, 60) },
    effort: typeof effort === 'string' && (EFFORT_LEVELS as readonly string[]).includes(effort) ? (effort as EffortLevel) : null,
    thinking: bool(obj(p.thinking).enabled),
    fastMode: bool(p.fast_mode),
    context: {
      usedPct: num(ctx.used_percentage, 0, 100),
      remainingPct: num(ctx.remaining_percentage, 0, 100),
      size: num(ctx.context_window_size, 1),
      usedTokens,
      input,
      output: num(cur.output_tokens),
      cacheRead,
      cacheWrite,
      totalInput: num(ctx.total_input_tokens),
      totalOutput: num(ctx.total_output_tokens),
    },
    limits: {
      fiveHour: window(limits.five_hour),
      sevenDay: window(limits.seven_day),
      spend: spendWindow ? { ...spendWindow, usedUsd: num(spend.used_usd), limitUsd: num(spend.limit_usd), period: text(spend.period, 16) } : null,
    },
    cost: {
      usd: num(cost.total_cost_usd),
      durationMs: num(cost.total_duration_ms),
      apiDurationMs: num(cost.total_api_duration_ms),
      linesAdded: num(cost.total_lines_added),
      linesRemoved: num(cost.total_lines_removed),
    },
    cache: pc
      ? { hitRatio: num(pc.hit_ratio, 0, 1), warm: bool(pc.warm), ttl: text(pc.ttl, 8), expiresAt: num(pc.expires_at) === null ? null : num(pc.expires_at)! * 1000 }
      : null,
    workspace: {
      projectDir: text(ws.project_dir, 4096),
      currentDir: text(ws.current_dir, 4096) ?? text(p.cwd, 4096),
      repoOwner: text(repo.owner, 80),
      repoName: text(repo.name, 80),
      gitWorktree: text(ws.git_worktree, 80),
      worktreeName: text(wt.name, 80),
      worktreeBranch: text(wt.branch, 120),
    },
    outputStyle: text(obj(p.output_style).name, 40),
    vimMode: text(obj(p.vim).mode, 16),
    agentName: text(obj(p.agent).name, 60),
    pr: prNumber !== null ? { number: prNumber, reviewState: text(pr.review_state, 24) } : null,
  };
}
