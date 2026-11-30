import { describe, expect, it } from 'vitest';
import { bar, countdown, duration, estUsd, tokens } from '../../../src/observability/hud/format.ts';
import { parsePorcelainV2 } from '../../../src/observability/hud/git.ts';
import { ALL_SHOWN, renderHud, type HudModel, type LayoutOptions } from '../../../src/observability/hud/layout.ts';
import { parseNative } from '../../../src/observability/hud/native.ts';
import { detectGlyphMode, GLYPHS, resolveColor, visibleWidth } from '../../../src/observability/hud/theme.ts';
import type { TelemetrySnapshot } from '../../../src/observability/session-telemetry/store.ts';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const FULL_PAYLOAD = {
  version: '2.1.332', session_id: 'abc', session_name: 'auth work',
  model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'high' }, thinking: { enabled: true }, fast_mode: false,
  context_window: {
    used_percentage: 25, remaining_percentage: 75, context_window_size: 200_000, total_input_tokens: 900_000, total_output_tokens: 40_000,
    current_usage: { input_tokens: 36_000, output_tokens: 3_000, cache_read_input_tokens: 12_000, cache_creation_input_tokens: 2_000 },
  },
  rate_limits: { five_hour: { used_percentage: 36, resets_at: NOW / 1000 + 2 * 3600 + 25 * 60 }, seven_day: { used_percentage: 100, resets_at: NOW / 1000 + 2 * 86400 + 11 * 3600 } },
  cost: { total_cost_usd: 0.4234, total_duration_ms: 494 * 60_000, total_api_duration_ms: 192_000, total_lines_added: 120, total_lines_removed: 30 },
  prompt_cache: { hit_ratio: 0.91, warm: true },
  workspace: { project_dir: '/p', current_dir: '/p', repo: { owner: 'o', name: 'r' } },
};

function snap(over: Partial<TelemetrySnapshot> = {}): TelemetrySnapshot {
  return {
    sessionId: 'abc', session: null,
    tools: { calls: 213, ok: 207, failed: 6, unique: 12, avgDurationMs: 40, top: [] },
    skills: { unique: 4, calls: 9, failed: 0, last: 'kilamu-code:orchestrate' },
    mcp: { servers: 3, tools: 5, calls: 18, failed: 1, lastServer: 'db' },
    subagents: { total: 5, active: 1, completed: 4, failed: 0, avgDurationMs: 1000, recent: [{ id: 'a1', type: 'Explore', state: 'running', model: null, startedAt: new Date(NOW - 125_000).toISOString(), endedAt: null, durationMs: null }] },
    teammates: { total: 0, active: 0, idle: 0, teams: 0, recent: [] },
    tasks: { total: 0, active: 0, completed: 0, failed: 0 },
    hooks: { unique: 8, calls: 34, failed: 0, registered: 14, last: 'telemetry:PostToolUse', ids: [] },
    ...over,
  };
}

function model(over: Partial<HudModel> = {}, payload: unknown = FULL_PAYLOAD): HudModel {
  return {
    nowMs: NOW, kilamuVersion: '0.1.0', native: parseNative(payload),
    git: { branch: 'perf/ab-bench-v2', detached: false, changed: 0, ahead: null, behind: null },
    telemetry: { state: 'on', snapshot: snap() }, execution: null, budgetPct: null, ...over,
  };
}
const opts = (over: Partial<LayoutOptions> = {}): LayoutOptions => ({ preset: 'focused', glyphs: GLYPHS.emoji, color: false, width: null, ...over });

describe('parseNative', () => {
  it('reads documented fields and converts epoch seconds to ms', () => {
    const n = parseNative(FULL_PAYLOAD);
    expect(n).toMatchObject({ claudeVersion: '2.1.332', effort: 'high', thinking: true, fastMode: false, sessionName: 'auth work' });
    expect(n.model).toEqual({ id: 'claude-opus-5-5', name: 'Opus 5.5' });
    expect(n.context).toMatchObject({ usedPct: 25, size: 200_000, usedTokens: 50_000, input: 36_000 });
    expect(n.limits.fiveHour!.resetsAt).toBe(NOW + (2 * 3600 + 25 * 60) * 1000);
    expect(n.cache).toMatchObject({ hitRatio: 0.91, warm: true });
  });

  it('turns missing, null, mistyped and out-of-range fields into null (never a guess)', () => {
    const n = parseNative({ model: {}, effort: { level: 'ultra' }, context_window: { used_percentage: null, current_usage: null }, rate_limits: { five_hour: { used_percentage: 140 } }, cost: { total_cost_usd: 'x' } });
    expect(n.model).toEqual({ id: null, name: null });
    expect(n.effort).toBeNull();
    expect(n.context.usedPct).toBeNull();
    expect(n.context.usedTokens).toBeNull();
    expect(n.limits.fiveHour).toBeNull();
    expect(n.cost.usd).toBeNull();
    expect(n.cache).toBeNull();
  });

  it.each([null, 'not json', 42, [], {}])('never throws on %j', (p) => {
    expect(() => parseNative(p)).not.toThrow();
  });

  it('strips terminal escapes from untrusted text', () => {
    const n = parseNative({ model: { display_name: 'Opus\u001b]0;pwned\u0007 5.5' }, workspace: { git_worktree: 'a\nb' } });
    expect(n.model.name).toBe('Opus ]0;pwned 5.5');
    expect(n.workspace.gitWorktree).toBe('a b');
  });
});

describe('format', () => {
  it('formats bars, durations, countdowns, tokens and estimated cost', () => {
    expect(bar(36, 8, GLYPHS.ascii)).toBe('[###-----]');
    expect(bar(150, 4, GLYPHS.ascii)).toBe('[####]');
    expect(bar(-5, 4, GLYPHS.ascii)).toBe('[----]');
    expect(duration(45_000)).toBe('45s');
    expect(duration(42 * 60_000)).toBe('42m');
    expect(duration(494 * 60_000)).toBe('8h14m');
    expect(duration((3 * 24 + 2) * 3_600_000)).toBe('3d2h');
    expect(countdown(null, NOW)).toBeNull();
    expect(countdown(NOW - 1, NOW)).toBe('now');
    expect(countdown(NOW + (2 * 86400 + 11 * 3600) * 1000, NOW)).toBe('2d11h');
    expect(tokens(950)).toBe('950');
    expect(tokens(12_345)).toBe('12K');
    expect(tokens(1_500)).toBe('1.5K');
    expect(tokens(2_000_000)).toBe('2.0M');
    expect(estUsd(0.4234)).toBe('~$0.42');
  });
});

describe('theme', () => {
  it('detects glyph modes from the environment', () => {
    expect(detectGlyphMode({ TERM: 'linux', LANG: 'en_US.UTF-8' }, 'linux')).toBe('ascii');
    expect(detectGlyphMode({ TERM: 'xterm-256color', LANG: 'C' }, 'linux')).toBe('ascii');
    expect(detectGlyphMode({ TERM: 'xterm-256color', LANG: 'en_US.UTF-8' }, 'linux')).toBe('emoji');
    expect(detectGlyphMode({ TERM: 'xterm-256color', LANG: 'en_US.UTF-8', TMUX: '/tmp/t' }, 'linux')).toBe('unicode');
    expect(detectGlyphMode({}, 'win32')).toBe('ascii');
    expect(detectGlyphMode({ WT_SESSION: '1' }, 'win32')).toBe('emoji');
    expect(detectGlyphMode({ TERM: 'xterm' }, 'darwin')).toBe('emoji');
  });

  it('honours NO_COLOR and FORCE_COLOR=0 over the config', () => {
    expect(resolveColor(true, {})).toBe(true);
    expect(resolveColor(true, { NO_COLOR: '1' })).toBe(false);
    expect(resolveColor(true, { FORCE_COLOR: '0' })).toBe(false);
    expect(resolveColor(false, {})).toBe(false);
  });

  it('measures visible width (ANSI zero-width, emoji double)', () => {
    expect(visibleWidth('\u001b[32mab\u001b[0m')).toBe(2);
    expect(visibleWidth('🔧1')).toBe(3);
  });
});

describe('renderHud', () => {
  it('focused: identity, model, limits, session and counters, no estimates', () => {
    const out = renderHud(model(), opts());
    expect(out.split('\n')).toEqual([
      '[KILAMU v0.1.0] | branch:perf/ab-bench-v2 | CC v2.1.332',
      'Model: Opus 5.5 | effort:high | thinking:on',
      '5h:[███░░░░░]36%(2h25m) | 7d:[████████]100%(2d11h)',
      'session:8h14m | ctx:[███░░░░░░░]25% 50K/200K | ~$0.42 | cache:91%',
      '🔧213 | fail:6 | SKL:4 | MCP:3 | 🤖1 | SUB:5 | HOOK:8/14',
    ]);
  });

  it('minimal: one line', () => {
    expect(renderHud(model(), opts({ preset: 'minimal' }))).toBe('[KILAMU v0.1.0] | Opus 5.5 | ctx:25% | branch:perf/ab-bench-v2');
  });

  it('full: adds token detail, counters detail and active agents; n/a where unavailable', () => {
    const out = renderHud(model(), opts({ preset: 'full', glyphs: GLYPHS.ascii }));
    expect(out).toContain('in:36K | out:3.0K | cache-read:12K | cache-write:2.0K | API:3m | +120/-30');
    expect(out).toContain('tools 213 (207 ok, 6 failed)');
    expect(out).toContain('* Explore 2m');
    const bare = renderHud(model({ telemetry: { state: 'uninitialized', snapshot: null } }, { model: { display_name: 'Haiku' } }), opts({ preset: 'full' }));
    expect(bare).toContain('effort:n/a');
    expect(bare).toContain('limits:n/a');
    expect(bare).toContain('ctx:n/a');
    expect(bare).toContain('counters:n/a (kilamu init)');
  });

  it('hides unavailable segments outside full: no rate limits, no effort, no telemetry', () => {
    const out = renderHud(model({ telemetry: { state: 'off', snapshot: null }, git: null }, { model: { display_name: 'Sonnet 5.5' }, context_window: { used_percentage: 10 } }), opts());
    expect(out).toBe('[KILAMU v0.1.0]\nModel: Sonnet 5.5\nctx:[█░░░░░░░░░]10%');
  });

  it('never prints a counter that was not observed, and falls back without a Kilamu version', () => {
    const out = renderHud(model({ kilamuVersion: null, telemetry: { state: 'on', snapshot: snap({ tools: { calls: 0, ok: 0, failed: 0, unique: 0, avgDurationMs: null, top: [] } }) } }), opts());
    expect(out.startsWith('[KILAMU] |')).toBe(true);
    expect(out).toContain('🔧0');
    expect(out).not.toContain('fail:');
    expect(out).not.toContain('TEAM:');
  });

  it('wraps at separators to the width and never exceeds it', () => {
    for (const width of [30, 50, 80]) {
      const out = renderHud(model(), opts({ width }));
      for (const row of out.split('\n')) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
    }
    expect(renderHud(model(), opts({ width: 50 }))).toContain('session:8h14m | ctx:[███░░░░░░░]25% 50K/200K\n~$0.42 | cache:91%');
  });

  it('respects show flags', () => {
    const out = renderHud(model(), opts({ show: { ...ALL_SHOWN, usageLimits: false, toolCalls: false, git: false, claudeVersion: false } }));
    expect(out).not.toContain('5h:');
    expect(out).not.toContain('🔧');
    expect(out).not.toContain('branch:');
    expect(out).not.toContain('CC v');
  });

  it('shows Kilamu execution progress and blockers', () => {
    const execution = {
      id: 'ex1', objective: 'Implement authentication', status: 'ACTIVE' as const, mode: 'SUBAGENT' as const, teamSize: 2, progressPct: 50,
      counts: { VERIFIED: 2, RUNNING: 1 }, total: 4, running: [{ taskId: 'T3', role: 'developer' as const, title: 'x' }], next: null, blockers: ['T4'], lastVerified: 'T2', budgetTokens: 1,
    };
    expect(renderHud(model({ execution }), opts())).toContain('exec:Implement authentication | TASK:2/4 | AGT:1 | blocked:1');
    expect(renderHud(model({ execution, budgetPct: 64 }), opts())).toContain('blocked:1 | budget:64%');
  });

  it('colours by health and emits no ANSI when colour is off', () => {
    const coloured = renderHud(model(), opts({ color: true }));
    expect(coloured).toContain('\u001b[31m7d:'); // 100% used → red
    expect(coloured).toContain('\u001b[32m5h:'); // 36% → green
    expect(renderHud(model(), opts())).not.toMatch(/\u001b\[/);
  });
});

describe('parsePorcelainV2', () => {
  it('reads branch, ahead/behind and changed tracked files', () => {
    const out = '# branch.oid 1234567890abcdef\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b src/x.ts\n2 R. N... 100644 100644 100644 a b R100 n.ts\to.ts\nu UU N... 1 2 3 4 a b c f.ts\n';
    expect(parsePorcelainV2(out)).toEqual({ branch: 'main', detached: false, changed: 3, ahead: 2, behind: 1 });
  });
  it('reports a detached HEAD by short commit, and no upstream as null', () => {
    expect(parsePorcelainV2('# branch.oid abcdef1234\n# branch.head (detached)\n')).toEqual({ branch: 'abcdef1', detached: true, changed: 0, ahead: null, behind: null });
    expect(parsePorcelainV2('# branch.oid (initial)\n# branch.head main\n')).toMatchObject({ branch: 'main', changed: 0 });
    expect(parsePorcelainV2('')).toBeNull();
  });
});

describe('data source matrix', () => {
  it('docs/STATUSLINE_DATA_SOURCES.md matches src/observability/hud/sources.ts', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { renderSourcesTable, METRIC_SOURCES } = await import('../../../src/observability/hud/sources.ts');
    // Windows checkouts may convert line endings to CRLF.
    const doc = readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'docs', 'STATUSLINE_DATA_SOURCES.md'), 'utf8').replace(/\r\n/g, '\n');
    const m = /<!-- BEGIN METRIC SOURCES \(generated\) -->\n([\s\S]*?)\n<!-- END METRIC SOURCES -->/.exec(doc);
    expect(m?.[1]).toBe(renderSourcesTable());
    expect(METRIC_SOURCES.every((s) => s.source && s.label)).toBe(true);
  });
});

describe('hardening (PR2 review)', () => {
  const execution = (objective: string) => ({
    id: 'ex1', objective, status: 'ACTIVE' as const, mode: 'SINGLE' as const, teamSize: 1, progressPct: 0,
    counts: {}, total: 1, running: [{ taskId: 'T1', role: 'developer' as const, title: 'x' }], next: null, blockers: [], lastVerified: null, budgetTokens: 1,
  });

  it('never prints control sequences or line breaks from execution text', () => {
    const evil = 'fix\u001b]0;pwned\u0007 bug\u001b[2J\nsecond\u009bline\u202e';
    for (const preset of ['focused', 'full'] as const) {
      const out = renderHud(model({ execution: execution(evil) }), opts({ preset }));
      expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
      expect(out.split('\n').filter((l) => l.includes('second'))).toHaveLength(1);
      expect(out).toContain('exec:fix ]0;pwned bug [2J second'); // sanitised, then clipped
    }
  });

  it('counts wide BMP emoji as two cells and combining marks as zero', () => {
    expect(visibleWidth('✅')).toBe(2);
    expect(visibleWidth('⚡x')).toBe(3);
    expect(visibleWidth('é')).toBe(1);
  });

  it('never splits a surrogate pair when clipping, and stays within the width', () => {
    const out = renderHud(model({}, { ...FULL_PAYLOAD, model: { display_name: '😀'.repeat(40) } }), opts({ width: 30 }));
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    for (const row of out.split('\n')) expect(visibleWidth(row)).toBeLessThanOrEqual(30);
  });

  it('full preset honours the show flags', () => {
    const out = renderHud(model(), opts({ preset: 'full', show: { ...ALL_SHOWN, toolCalls: false, subagents: false, context: false, cacheMetrics: false } }));
    expect(out).not.toContain('tools 213');
    expect(out).not.toContain('Explore');
    expect(out).not.toContain('in:36K');
    expect(out).not.toContain('cache-read');
  });

  it('reads the branch from .git/HEAD without git, including worktrees and a detached HEAD', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { readHeadBranch } = await import('../../../src/observability/hud/git.ts');
    const d = mkdtempSync(join(tmpdir(), 'kilamu-head-'));
    try {
      mkdirSync(join(d, 'repo', '.git'), { recursive: true });
      mkdirSync(join(d, 'repo', 'src', 'deep'), { recursive: true });
      writeFileSync(join(d, 'repo', '.git', 'HEAD'), 'ref: refs/heads/feat/x\n');
      expect(readHeadBranch(join(d, 'repo', 'src', 'deep'))).toEqual({ branch: 'feat/x', detached: false, changed: null, ahead: null, behind: null });
      mkdirSync(join(d, 'wtgit'), { recursive: true });
      writeFileSync(join(d, 'wtgit', 'HEAD'), 'abcdef0123456789abcdef0123456789abcdef01\n');
      mkdirSync(join(d, 'wt'));
      writeFileSync(join(d, 'wt', '.git'), 'gitdir: ../wtgit\n');
      expect(readHeadBranch(join(d, 'wt'))).toMatchObject({ branch: 'abcdef0', detached: true });
      expect(readHeadBranch(tmpdir() === d ? d : join(d, 'none-such'))).toBeNull();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('counts FE0F emoji as two cells and clips to tiny widths', async () => {
    const { clipWidth } = await import('../../../src/observability/hud/theme.ts');
    expect(visibleWidth('\u2764\ufe0f')).toBe(2);
    expect(visibleWidth('\u2714\ufe0fok')).toBe(4);
    expect(clipWidth('abcdef', 2, '...')).toBe('..');
    expect(visibleWidth(clipWidth('😀😀😀', 3, '…'))).toBeLessThanOrEqual(3);
  });

  it('allows the git probe only in the trusted project\'s own repository', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { gitProbeAllowed } = await import('../../../src/observability/hud/git.ts');
    const d = mkdtempSync(join(tmpdir(), 'kilamu-probe-'));
    try {
      const repo = join(d, 'repo');
      mkdirSync(join(repo, '.git'), { recursive: true });
      mkdirSync(join(repo, 'pkg', 'app'), { recursive: true }); // project initialised in a monorepo subfolder
      mkdirSync(join(repo, 'pkg', 'app', 'vendor', 'lib', '.git'), { recursive: true }); // nested repo inside the project
      mkdirSync(join(d, 'elsewhere', '.git'), { recursive: true });
      writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      const project = join(repo, 'pkg', 'app');
      expect(gitProbeAllowed(project, project)).toBe(true);
      expect(gitProbeAllowed(repo, repo)).toBe(true);
      expect(gitProbeAllowed(join(project, 'vendor', 'lib'), project)).toBe(false);
      expect(gitProbeAllowed(join(d, 'elsewhere'), project)).toBe(false);
      expect(gitProbeAllowed(join(d, 'missing'), project)).toBe(false);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('scopes hook counts to the hooks the config enables', async () => {
    const { scopeHooksToConfig } = await import('../../../src/observability/session-telemetry/observe.ts');
    const { DEFAULT_CONFIG } = await import('../../../src/core/config.ts');
    const hooks = { unique: 3, registered: 14, ids: ['session-start', 'telemetry:PostToolUse', 'track-read'] };
    scopeHooksToConfig(hooks, structuredClone(DEFAULT_CONFIG));
    expect(hooks).toMatchObject({ registered: 12, unique: 2 }); // track-read and compression are opt-in
  });
});
