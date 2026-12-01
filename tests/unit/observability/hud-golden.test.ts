import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderHud, type HudModel, type StatuslinePreset, type TelemetryState } from '../../../src/observability/hud/layout.ts';
import { statuslineWidth } from '../../../src/observability/hud/model.ts';
import { parseNative } from '../../../src/observability/hud/native.ts';
import { resolveColor, resolveGlyphs, visibleWidth, type GlyphSetting } from '../../../src/observability/hud/theme.ts';
import type { TelemetrySnapshot } from '../../../src/observability/session-telemetry/store.ts';

/**
 * Golden statusline renders. Each `tests/fixtures/hud/<name>.json` holds Claude Code's statusline payload,
 * the git facts, the session telemetry and the environment; `<name>.golden.txt` is the exact expected
 * output (ANSI codes included in the colour case). The renderer is fed the same way as `kilamu statusline`:
 * width from COLUMNS, colour from the config and NO_COLOR, glyphs from the setting.
 */

const DIR = resolve(import.meta.dirname, '..', '..', 'fixtures', 'hud');

interface Fixture {
  description: string;
  preset: StatuslinePreset;
  execution: HudModel['execution'];
  budgetPct: number | null;
  nowMs: number;
  env: Record<string, string>;
  colors: boolean;
  glyphs: GlyphSetting;
  kilamuVersion: string | null;
  payload: unknown;
  git: HudModel['git'];
  telemetry: { state: TelemetryState; snapshot: DeepPartial<TelemetrySnapshot> | null };
}
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** Every counter at zero: fixtures state only the values they are about. */
const ZERO_SNAPSHOT: TelemetrySnapshot = {
  sessionId: 'fixture-session', session: null,
  tools: { calls: 0, ok: 0, failed: 0, unique: 0, avgDurationMs: null, top: [] },
  skills: { calls: 0, unique: 0, failed: 0, last: null },
  mcp: { servers: 0, tools: 0, calls: 0, failed: 0, lastServer: null },
  subagents: { total: 0, active: 0, completed: 0, failed: 0, avgDurationMs: null, recent: [] },
  teammates: { total: 0, active: 0, idle: 0, teams: 0, recent: [] },
  tasks: { total: 0, active: 0, completed: 0, failed: 0 },
  hooks: { unique: 0, calls: 0, failed: 0, registered: 0, last: null, ids: [] },
};

function snapshot(partial: DeepPartial<TelemetrySnapshot>): TelemetrySnapshot {
  const out = structuredClone(ZERO_SNAPSHOT) as unknown as Record<string, Record<string, unknown>>;
  for (const [k, v] of Object.entries(partial)) Object.assign(out[k]!, v);
  return out as unknown as TelemetrySnapshot;
}

/** Render a fixture exactly as `kilamu statusline` would, from its environment. */
function render(f: Fixture): string {
  const env = { TERM: 'xterm-256color', LANG: 'en_US.UTF-8', ...f.env };
  const model: HudModel = {
    nowMs: f.nowMs, kilamuVersion: f.kilamuVersion, native: parseNative(f.payload), git: f.git,
    telemetry: { state: f.telemetry.state, snapshot: f.telemetry.snapshot ? snapshot(f.telemetry.snapshot) : null },
    execution: f.execution, budgetPct: f.budgetPct,
  };
  return renderHud(model, { preset: f.preset, glyphs: resolveGlyphs(f.glyphs, env), color: resolveColor(f.colors, env), width: statuslineWidth(env) });
}

const names = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
const load = (name: string) => ({
  fixture: JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as Fixture,
  // Windows checkouts may convert line endings to CRLF.
  golden: readFileSync(join(DIR, `${name}.golden.txt`), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, ''),
});

describe('statusline golden renders', () => {
  it('covers every case the spec requires', () => {
    for (const required of ['normal', 'clean-repo', 'dirty-every-symbol', 'detached-head', 'no-git-repo', 'long-branch', 'zero-values', 'bars-100', 'bars-0', 'missing-fields', 'no-color', 'narrow-terminal', 'durations-days', 'preset-minimal', 'preset-full', 'execution-team']) {
      expect(names).toContain(required);
    }
  });

  it.each(names)('%s', (name) => {
    const { fixture, golden } = load(name);
    expect(render(fixture)).toBe(golden);
  });

  it.each(names)('%s: one line for minimal, the three spec lines first otherwise, never wider than the terminal', (name) => {
    const { fixture } = load(name);
    // eslint-disable-next-line no-control-regex
    const lines = render(fixture).replace(/\u001b\[[0-9;]*m/g, '').split('\n');
    if (fixture.preset === 'minimal') expect(lines).toHaveLength(1);
    else {
      expect(lines[0]).toMatch(/^\[KILAMU/);
      expect(lines[1]).toMatch(/^Model: /);
      // Exactly three lines unless an execution or the full preset adds rows below them.
      if (fixture.preset === 'focused' && !fixture.execution) expect(lines).toHaveLength(3);
    }
    const width = statuslineWidth(fixture.env);
    if (width !== null) for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(width);
  });

  it('never shows the Claude Code version, even though every payload carries one', () => {
    for (const name of names) {
      const { fixture } = load(name);
      const version = (fixture.payload as { version?: string }).version;
      if (version) expect(render(fixture)).not.toContain(version);
      expect(render(fixture)).not.toMatch(/CC v|wt:|fast:|spend:/);
    }
  });
});
