import type { Db } from '../../persistence/db.ts';
import { parseNative, type NativeStatus } from './native.ts';

/** Rewrite an unchanged snapshot at most this often (so `as of` stays meaningful without a write per refresh). */
export const SNAPSHOT_REFRESH_MS = 60_000;

/**
 * Persist the parsed statusline input of one session (telemetry.db). Skipped when nothing but the running
 * durations changed and the stored copy is younger than SNAPSHOT_REFRESH_MS. Stores the validated NativeStatus, never the raw payload.
 */
export function saveNativeSnapshot(db: Db, sessionId: string, native: NativeStatus, nowMs: number): boolean {
  const json = JSON.stringify(native);
  const prev = db.prepare('SELECT at, native_json FROM statusline_snapshots WHERE session_id = ?').get(sessionId) as { at: number; native_json: string } | undefined;
  if (prev && nowMs - prev.at >= 0 && nowMs - prev.at < SNAPSHOT_REFRESH_MS && stable(prev.native_json) === stable(json)) return false;
  db.prepare(`INSERT INTO statusline_snapshots(session_id, at, native_json) VALUES(?,?,?)
    ON CONFLICT(session_id) DO UPDATE SET at = excluded.at, native_json = excluded.native_json`).run(sessionId, Math.round(nowMs), json);
  return true;
}

/** The snapshot without the fields that change on every refresh (session and API durations), for the throttle. */
function stable(json: string): string {
  try {
    const n = JSON.parse(json) as NativeStatus;
    return JSON.stringify({ ...n, cost: { ...n.cost, durationMs: null, apiDurationMs: null } });
  } catch {
    return json;
  }
}

/**
 * The last statusline snapshot of a session, re-validated through parseNative-compatible shape checks
 * (the database is local, but its content is still treated as untrusted). Null when none was captured.
 */
export function loadNativeSnapshot(db: Db, sessionId: string): { native: NativeStatus; at: number } | null {
  const row = db.prepare('SELECT at, native_json FROM statusline_snapshots WHERE session_id = ?').get(sessionId) as { at: number; native_json: string } | undefined;
  if (!row) return null;
  try {
    const n = JSON.parse(row.native_json) as NativeStatus;
    return { native: reparse(n), at: row.at };
  } catch {
    return null;
  }
}

/** Map a stored NativeStatus back through parseNative so every field is re-validated and re-sanitised. */
function reparse(n: NativeStatus): NativeStatus {
  const sec = (ms: number | null | undefined) => (typeof ms === 'number' ? ms / 1000 : undefined);
  return parseNative({
    version: n.claudeVersion, session_id: n.sessionId, session_name: n.sessionName,
    model: { id: n.model?.id, display_name: n.model?.name }, effort: { level: n.effort }, thinking: { enabled: n.thinking }, fast_mode: n.fastMode,
    context_window: {
      used_percentage: n.context?.usedPct, remaining_percentage: n.context?.remainingPct, context_window_size: n.context?.size,
      total_input_tokens: n.context?.totalInput, total_output_tokens: n.context?.totalOutput,
      current_usage: { input_tokens: n.context?.input, output_tokens: n.context?.output, cache_read_input_tokens: n.context?.cacheRead, cache_creation_input_tokens: n.context?.cacheWrite },
    },
    rate_limits: {
      five_hour: n.limits?.fiveHour ? { used_percentage: n.limits.fiveHour.usedPct, resets_at: sec(n.limits.fiveHour.resetsAt) } : undefined,
      seven_day: n.limits?.sevenDay ? { used_percentage: n.limits.sevenDay.usedPct, resets_at: sec(n.limits.sevenDay.resetsAt) } : undefined,
      spend_limit: n.limits?.spend ? { used_percentage: n.limits.spend.usedPct, resets_at: sec(n.limits.spend.resetsAt), used_usd: n.limits.spend.usedUsd, limit_usd: n.limits.spend.limitUsd, period: n.limits.spend.period } : undefined,
    },
    cost: { total_cost_usd: n.cost?.usd, total_duration_ms: n.cost?.durationMs, total_api_duration_ms: n.cost?.apiDurationMs, total_lines_added: n.cost?.linesAdded, total_lines_removed: n.cost?.linesRemoved },
    prompt_cache: n.cache ? { hit_ratio: n.cache.hitRatio, warm: n.cache.warm, ttl: n.cache.ttl, expires_at: sec(n.cache.expiresAt) } : undefined,
    workspace: {
      project_dir: n.workspace?.projectDir, current_dir: n.workspace?.currentDir, git_worktree: n.workspace?.gitWorktree,
      repo: { owner: n.workspace?.repoOwner, name: n.workspace?.repoName },
    },
    worktree: { name: n.workspace?.worktreeName, branch: n.workspace?.worktreeBranch },
    output_style: { name: n.outputStyle }, vim: { mode: n.vimMode }, agent: { name: n.agentName },
    pr: n.pr ? { number: n.pr.number, review_state: n.pr.reviewState } : undefined,
  });
}
