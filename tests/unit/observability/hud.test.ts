import { describe, expect, it } from 'vitest';
import { bar, countdown, duration, estUsd, tokens } from '../../../src/observability/hud/format.ts';
import { ALL_SHOWN, cacheReadShare, renderHud, type HudModel, type LayoutOptions } from '../../../src/observability/hud/layout.ts';
import { parseNative } from '../../../src/observability/hud/native.ts';
import { detectGlyphMode, GLYPHS, resolveColor, usageTone, visibleWidth } from '../../../src/observability/hud/theme.ts';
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
    git: { branch: 'perf/ab-bench-v2', detached: false, changed: 0, ahead: null, behind: null, staged: 0, modified: 0, untracked: 0, conflicts: 0, stashes: 0 },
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
    expect(estUsd(9.994)).toBe('~$9.99');
    expect(estUsd(9.996)).toBe('~$10'); // whole dollars from 10, after rounding to cents
    expect(estUsd(19.2)).toBe('~$19');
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
  it('renders exactly three lines in the spec order (golden cases: hud-golden.test.ts)', () => {
    expect(renderHud(model(), opts()).split('\n')).toEqual([
      '[KILAMU v0.1.0] branch:perf/ab-bench-v2 ✓',
      'Model: Opus 5.5 | effort:high | thinking:on | 5h:[███░░░░░]36%(2h25m) | 7d:[████████]100%(2d11h) | session:8h14m | ctx:[███░░░░░░░]25% 50K/200K | ~$0.42 | cache:24%',
      '🔧213 | fail:6 | SKL:9 | MCP:18 | 🤖1 | SUB:5 | HOOK:8/14',
    ]);
  });

  it('minimal is one line; full keeps the three lines and adds detail rows below them', () => {
    expect(renderHud(model(), opts({ preset: 'minimal' }))).toBe('[KILAMU v0.1.0] | Opus 5.5 | ctx:25% | branch:perf/ab-bench-v2 ✓');
    const focused = renderHud(model(), opts()).split('\n');
    const full = renderHud(model(), opts({ preset: 'full', glyphs: GLYPHS.ascii })).split('\n');
    expect(full.slice(0, 3)).toEqual(renderHud(model(), opts({ glyphs: GLYPHS.ascii })).split('\n'));
    expect(focused).toHaveLength(3);
    expect(full.slice(3)).toEqual([
      'in:36K | out:3.0K | cache-read:12K | cache-write:2.0K | API:3m | +120/-30',
      'tools 213 (207 ok, 6 failed) | skills 4/9 calls | MCP 3 srv 18 calls 1 err | hooks 34 runs',
      '* Explore 2m',
    ]);
  });

  it('shows the Kilamu execution as a fourth line, and TEAM after HOOK once a teammate was seen', () => {
    const execution = {
      id: 'ex1', objective: 'Implement authentication', status: 'COMPLETED' as const, mode: 'SUBAGENT' as const, teamSize: 2, progressPct: 100,
      counts: { VERIFIED: 4 }, total: 4, running: [], next: null, blockers: [], lastVerified: 'T4', budgetTokens: 1,
    };
    const out = renderHud(model({ execution, telemetry: { state: 'on', snapshot: snap({ teammates: { total: 2, active: 1, idle: 1, teams: 1, recent: [] } }) } }), opts()).split('\n');
    expect(out[2]).toBe('🔧213 | fail:6 | SKL:9 | MCP:18 | 🤖1 | SUB:5 | HOOK:8/14 | TEAM:1/2');
    expect(out[3]).toBe('exec:Implement authentication | TASK:4/4 | AGT:0 | COMPLETED');
    const hidden = renderHud(model({ execution }), opts({ show: { ...ALL_SHOWN, taskProgress: false, teams: false } }));
    expect(hidden.split('\n')).toHaveLength(3);
  });

  it('never prints control sequences from an execution objective', () => {
    const execution = {
      id: 'ex1', objective: 'fix\u001b]0;pwned\u0007 bug\u001b[2J\nsecond\u009bline\u202e', status: 'ACTIVE' as const, mode: 'SINGLE' as const, teamSize: 1, progressPct: 0,
      counts: {}, total: 1, running: [{ taskId: 'T1', role: 'developer' as const, title: 'x' }], next: null, blockers: [], lastVerified: null, budgetTokens: 1,
    };
    for (const preset of ['focused', 'full'] as const) {
      const out = renderHud(model({ execution }), opts({ preset }));
      expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
      expect(out).toContain('exec:fix ]0;pwned bug [2J second');
    }
  });

  it('respects show flags, leaving out a line whose every field is hidden', () => {
    const out = renderHud(model(), opts({ show: { ...ALL_SHOWN, usageLimits: false, git: false, toolCalls: false, skills: false, mcp: false, subagents: false, hooks: false } }));
    expect(out).toBe('[KILAMU v0.1.0]\nModel: Opus 5.5 | effort:high | thinking:on | session:8h14m | ctx:[███░░░░░░░]25% 50K/200K | ~$0.42 | cache:24%');
  });

  it('colours usage green below 60, yellow from 60 to 85, red above 85', () => {
    expect([0, 59, 60, 85, 86, 100].map(usageTone)).toEqual(['good', 'good', 'warn', 'warn', 'bad', 'bad']);
    // The colour follows the percentage shown: 85.4% prints 85% (yellow), 59.6% prints 60% (yellow).
    const rounded = renderHud(model({}, { ...FULL_PAYLOAD, rate_limits: { five_hour: { used_percentage: 59.6 }, seven_day: { used_percentage: 85.4 } } }), opts({ color: true }));
    expect(rounded).toContain('\u001b[33m5h:[█████░░░]60%(?)');
    expect(rounded).toContain('\u001b[33m7d:[███████░]85%(?)');
    const coloured = renderHud(model(), opts({ color: true }));
    expect(coloured).toContain('\u001b[31m7d:'); // 100% used: red
    expect(coloured).toContain('\u001b[32m5h:'); // 36%: green
    expect(coloured).toContain('\u001b[31mfail:6');
    expect(renderHud(model(), opts())).not.toMatch(/\u001b\[/);
  });

  it('computes the cache share from the latest request: cache read / (input + cache write + cache read)', () => {
    expect(cacheReadShare(parseNative(FULL_PAYLOAD).context)).toBeCloseTo(24); // 12K / 50K
    expect(cacheReadShare(parseNative({}).context)).toBeNull();
    expect(cacheReadShare(parseNative({ context_window: { current_usage: { cache_read_input_tokens: 5_000 } } }).context)).toBeNull(); // not an invented 100%
    expect(cacheReadShare(parseNative({ context_window: { current_usage: { input_tokens: 0, cache_read_input_tokens: 0 } } }).context)).toBeNull();
  });

  it('shows behind-only and conflicts, conflicts in red', () => {
    const git = { branch: 'main', detached: false, changed: 1, ahead: 0, behind: 3, staged: 0, modified: 0, untracked: 0, conflicts: 1, stashes: 0 };
    expect(renderHud(model({ git }), opts()).split('\n')[0]).toBe('[KILAMU v0.1.0] branch:main ↓3 =1');
    const coloured = renderHud(model({ git }), opts({ color: true })).split('\n')[0];
    expect(coloured).toContain('\u001b[33m↓3\u001b[0m \u001b[31m=1\u001b[0m');
  });

  it('drops whole fields from the right and never exceeds the width', () => {
    for (let width = 1; width <= 200; width++) {
      const out = renderHud(model(), opts({ width }));
      const lines = out.split('\n');
      expect(lines).toHaveLength(3);
      for (const row of lines) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
      const full = renderHud(model(), opts()).split('\n');
      // Every kept line is a field-aligned prefix of the full line, unless its lone first field had to be cut.
      lines.forEach((row, i) => {
        const sep = i === 0 ? ' ' : ' | ';
        if (!row.endsWith('…')) expect(full[i] === row || full[i]!.startsWith(row + sep)).toBe(true);
      });
    }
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
  it('never prints control sequences or line breaks from branch or model names', () => {
    const evil = 'fix\u001b]0;pwned\u0007 bug\u001b[2J\nsecond\u009bline\u202e';
    const out = renderHud(model({ git: { branch: evil, detached: false, changed: 0, ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, conflicts: 0, stashes: 0 } }, { ...FULL_PAYLOAD, model: { display_name: evil } }), opts());
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
    expect(out.split('\n')).toHaveLength(3);
    expect(out).toContain('branch:fix ]0;pwned bug [2J s…'); // sanitised, then cut to 24 cells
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
      expect(readHeadBranch(join(d, 'repo', 'src', 'deep'))).toMatchObject({ branch: 'feat/x', detached: false, changed: null, ahead: null, behind: null, staged: null });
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
