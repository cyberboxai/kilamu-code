import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { health, renderDashboard, type DashboardOptions } from '../../../src/observability/hud/dashboard.ts';
import type { HudModel } from '../../../src/observability/hud/layout.ts';
import { loadNativeSnapshot, saveNativeSnapshot, SNAPSHOT_REFRESH_MS } from '../../../src/observability/hud/native-store.ts';
import { parseNative } from '../../../src/observability/hud/native.ts';
import { GLYPHS, visibleWidth } from '../../../src/observability/hud/theme.ts';
import { openTelemetryDb } from '../../../src/observability/session-telemetry/db.ts';
import type { TelemetrySnapshot } from '../../../src/observability/session-telemetry/store.ts';
import { sessionBanner, type BannerFacts } from '../../../src/observability/terminal-logger/session-banner.ts';
import type { Runtime } from '../../../src/runtime.ts';
import { tempProject } from '../../helpers/tmp.ts';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const payload = {
  version: '2.1.332', session_id: 's1', model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'high' }, thinking: { enabled: true }, fast_mode: false,
  context_window: { used_percentage: 25, context_window_size: 200_000, current_usage: { input_tokens: 40_000, output_tokens: 3_000, cache_read_input_tokens: 8_000, cache_creation_input_tokens: 2_000 } },
  rate_limits: { five_hour: { used_percentage: 36, resets_at: NOW / 1000 + 8_700 } },
  cost: { total_cost_usd: 0.42, total_duration_ms: 494 * 60_000 }, prompt_cache: { hit_ratio: 0.91, warm: true },
};
const snap: TelemetrySnapshot = {
  sessionId: 's1', session: { firstAt: new Date(NOW - 3e6).toISOString(), lastAt: new Date(NOW).toISOString(), endedAt: null, endReason: null, starts: 1, resumes: 0, compactions: 1, events: 250 },
  tools: { calls: 213, ok: 207, failed: 6, unique: 12, avgDurationMs: 41, top: [{ name: 'Bash', calls: 120, failed: 4 }] },
  skills: { unique: 4, calls: 9, failed: 0, last: 'kilamu-code:orchestrate' },
  mcp: { servers: 3, tools: 5, calls: 18, failed: 1, lastServer: 'db' },
  subagents: { total: 5, active: 1, completed: 4, failed: 0, avgDurationMs: 90_000, recent: [{ id: 'a1', type: 'Explore', state: 'running', model: 'claude-haiku-5-5', startedAt: new Date(NOW - 125_000).toISOString(), endedAt: null, durationMs: null }] },
  teammates: { total: 1, active: 1, idle: 0, teams: 1, recent: [{ name: 'backend', state: 'active', team: 'auth' }] },
  tasks: { total: 2, active: 1, completed: 1, failed: 0 },
  hooks: { unique: 8, calls: 34, failed: 0, registered: 12, last: 'session-start', ids: [] },
};
const model = (over: Partial<HudModel> = {}, p: unknown = payload): HudModel => ({
  nowMs: NOW, kilamuVersion: '0.1.0', native: parseNative(p), git: { branch: 'main', detached: false, changed: 2, ahead: 1, behind: null, staged: 1, modified: 1, untracked: 0, conflicts: 0, stashes: 0 },
  telemetry: { state: 'on', snapshot: snap }, execution: null, budgetPct: null, ...over,
});
const o = (over: Partial<DashboardOptions> = {}): DashboardOptions => ({ view: 'full', glyphs: GLYPHS.ascii, color: false, width: 72, nativeAt: NOW - 4_000, ...over });

describe('renderDashboard', () => {
  it('renders every row at exactly the requested width, with real values', () => {
    const lines = renderDashboard(model(), o());
    for (const l of lines) expect(visibleWidth(l)).toBe(72);
    const text = lines.join('\n');
    expect(text).toContain('Version: 0.1.0');
    expect(text).not.toContain('Claude Code: v'); // removed from the HUD
    expect(text).toContain('Branch: main (2 changed) ^1'); // ASCII ahead is ^ (+ means staged)
    expect(text).toContain('Tools: 213   Successful: 207   Failed: 6');
    expect(text).toContain('* Explore  running 2m · claude-haiku-5-5');
    expect(text).toContain('Claude Code data as of 4s ago');
    expect(text).not.toContain('ANALYTICS');
  });

  it('analytics and verbose add their sections', () => {
    const a = renderDashboard(model(), o({ view: 'analytics' })).join('\n');
    expect(a).toContain('Top tools: Bash 120 (4✗)');
    expect(a).toContain('Success rate: 97%   Compactions: 1');
    const v = renderDashboard(model(), o({ view: 'verbose' })).join('\n');
    expect(v).toContain('TELEMETRY');
    expect(v).toContain('Model id: claude-opus-5-5');
  });

  it('prints n/a (never a guess) and says why counters are missing', () => {
    const text = renderDashboard(model({ telemetry: { state: 'uninitialized', snapshot: null } }, null), o({ nativeAt: null })).join('\n');
    expect(text).toContain('Model: n/a   Effort: n/a');
    expect(text).toContain('5h    n/a');
    expect(text).toContain('Session counters: n/a (run `kilamu init` in this project)');
    expect(text).toContain('no statusline data captured yet');
  });

  it('sanitises every cell and clamps the width', () => {
    const execution = { id: 'e', objective: 'evil\u001b]0;x\u0007\nobjective', status: 'ACTIVE' as const, mode: 'SINGLE' as const, teamSize: 1, progressPct: 0, counts: {}, total: 1, running: [], next: null, blockers: [], lastVerified: null, budgetTokens: 1 };
    const lines = renderDashboard(model({ execution }), o({ width: 10 }));
    expect(lines.join('\n')).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
    for (const l of lines) expect(visibleWidth(l)).toBe(44);
  });
});

describe('health', () => {
  it('is HEALTHY, WARNING or CRITICAL from observed values only', () => {
    expect(health(model()).level).toBe('HEALTHY');
    expect(health(model({}, { ...payload, context_window: { used_percentage: 75 } }))).toEqual({ level: 'WARNING', reasons: ['context 75%'] });
    expect(health(model({}, { ...payload, rate_limits: { seven_day: { used_percentage: 100 } } })).level).toBe('CRITICAL');
    expect(health(model({ telemetry: { state: 'on', snapshot: { ...snap, hooks: { ...snap.hooks, failed: 2 } } } })).level).toBe('WARNING');
  });
});

describe('statusline snapshots', () => {
  let rt: Runtime;
  let cleanup: () => void;
  beforeAll(() => ({ rt, cleanup } = tempProject('kilamu-snap-')));
  afterAll(() => cleanup());

  it('saves only on change or after the refresh interval, and re-validates on load', () => {
    const db = openTelemetryDb(rt.paths);
    try {
      const n = parseNative(payload);
      expect(saveNativeSnapshot(db, 's1', n, NOW)).toBe(true);
      expect(saveNativeSnapshot(db, 's1', n, NOW + 1_000)).toBe(false);
      // only the running durations changed: still throttled
      expect(saveNativeSnapshot(db, 's1', parseNative({ ...payload, cost: { ...payload.cost, total_duration_ms: 999_999 } }), NOW + 2_000)).toBe(false);
      expect(saveNativeSnapshot(db, 's1', n, NOW + SNAPSHOT_REFRESH_MS + 1)).toBe(true);
      expect(saveNativeSnapshot(db, 's1', parseNative({ ...payload, effort: { level: 'max' } }), NOW + SNAPSHOT_REFRESH_MS + 2)).toBe(true);
      const loaded = loadNativeSnapshot(db, 's1')!;
      expect(loaded.native.effort).toBe('max');
      expect(loaded.native.limits.fiveHour!.resetsAt).toBe(NOW + 8_700_000);
      expect(loaded.native.context.usedTokens).toBe(50_000);
      // a tampered row is re-sanitised and re-validated, not trusted
      db.prepare("UPDATE statusline_snapshots SET native_json = ? WHERE session_id = 's1'").run(JSON.stringify({ ...n, model: { id: 'x\u001b[31m', name: 'y' }, effort: 'ultra' }));
      const t = loadNativeSnapshot(db, 's1')!;
      expect(t.native.model.id).toBe('x [31m');
      expect(t.native.effort).toBeNull();
      expect(loadNativeSnapshot(db, 'none')).toBeNull();
    } finally {
      db.close();
    }
  });
});

describe('sessionBanner', () => {
  const facts = (over: Partial<BannerFacts> = {}): BannerFacts => ({
    source: 'startup', verbosity: 'normal', version: '0.1.0', telemetry: 'on', hooks: 12, preset: 'focused', statuslineInstalled: true,
    execution: { objective: 'Add auth', verified: 2, total: 5, running: 1, blocked: 0 }, reconciled: 0, ...over,
  });
  it('normal: one line with real facts', () => {
    expect(sessionBanner(facts())).toBe('Kilamu Code v0.1.0 · telemetry on · execution "Add auth": 2/5 verified, 1 running · kilamu hud show');
    expect(sessionBanner(facts({ execution: null }))).toBe('Kilamu Code v0.1.0 · telemetry on · no active execution · kilamu hud show');
  });
  it('quiet: silent unless tasks were reconciled', () => {
    expect(sessionBanner(facts({ verbosity: 'quiet' }))).toBeNull();
    expect(sessionBanner(facts({ verbosity: 'quiet', reconciled: 2 }))).toBe('Kilamu Code v0.1.0: 2 interrupted task(s) reconciled: verify before redoing');
  });
  it('verbose: a short block', () => {
    const b = sessionBanner(facts({ verbosity: 'verbose', statuslineInstalled: false, source: 'resume' }))!;
    expect(b.split('\n')).toEqual([
      'Kilamu Code v0.1.0 (resumed)',
      'Telemetry on · 12 Kilamu hooks enabled · HUD preset focused (statusline not installed: kilamu hud setup)',
      'Execution: "Add auth": 2/5 verified, 1 running',
      'Dashboard: kilamu hud show · Activity: kilamu hud log',
    ]);
  });
  it('is not repeated after /compact or /clear', () => {
    expect(sessionBanner(facts({ source: 'compact' }))).toBeNull();
    expect(sessionBanner(facts({ source: 'clear' }))).toBeNull();
  });
});
