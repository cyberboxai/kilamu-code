import type { HudState } from '../../core/types.ts';
import type { TelemetrySnapshot } from '../session-telemetry/store.ts';
import { bar, countdown, duration, estUsd, pct, tokens } from './format.ts';
import type { NativeStatus } from './native.ts';
import { clipWidth, displaySafe, healthTone, paint, visibleWidth, type Glyphs, type Tone } from './theme.ts';

/**
 * Pure HUD renderer (no I/O). Every value comes from the model passed in; a value that is not
 * available is omitted (or shown as `n/a` in the `full` preset), never estimated. Values that are
 * Claude Code's own estimates (cost) carry `~`. Metric sources: docs/STATUSLINE_DATA_SOURCES.md.
 */

export type StatuslinePreset = 'minimal' | 'focused' | 'full';

export interface GitInfo {
  branch: string | null;
  /** HEAD is detached (branch then holds the short commit). */
  detached: boolean;
  /** Changed tracked files; null when not measured. */
  changed: number | null;
  ahead: number | null;
  behind: number | null;
}

export type TelemetryState = 'on' | 'off' | 'uninitialized' | 'error';

export interface HudModel {
  nowMs: number;
  kilamuVersion: string | null;
  native: NativeStatus;
  git: GitInfo | null;
  telemetry: { state: TelemetryState; snapshot: TelemetrySnapshot | null };
  execution: HudState['execution'];
  /** Share of the active execution's token budget left (MEASURED from statusline deltas); null when unknown. */
  budgetPct: number | null;
}

export interface ShowFlags {
  kilamuVersion: boolean;
  claudeVersion: boolean;
  git: boolean;
  model: boolean;
  effort: boolean;
  context: boolean;
  usageLimits: boolean;
  sessionDuration: boolean;
  cost: boolean;
  cacheMetrics: boolean;
  toolCalls: boolean;
  skills: boolean;
  mcp: boolean;
  subagents: boolean;
  teams: boolean;
  hooks: boolean;
  agents: boolean;
  taskProgress: boolean;
}

export const ALL_SHOWN: ShowFlags = {
  kilamuVersion: true, claudeVersion: true, git: true, model: true, effort: true, context: true, usageLimits: true,
  sessionDuration: true, cost: true, cacheMetrics: true, toolCalls: true, skills: true, mcp: true, subagents: true,
  teams: true, hooks: true, agents: true, taskProgress: true,
};

export interface LayoutOptions {
  preset: StatuslinePreset;
  glyphs: Glyphs;
  color: boolean;
  /** Usable columns; null = unknown (no wrapping). */
  width: number | null;
  show?: ShowFlags;
}

interface Seg {
  text: string;
  tone: Tone;
}

/** Every segment is sanitised here, so no source (objective, branch, model name, ...) can print control sequences. */
const seg = (text: string, tone: Tone = 'plain'): Seg => ({ text: displaySafe(text).replace(/ {2,}/g, ' '), tone });
const SEP = ' | ';

function clip(s: string, max: number, g: Glyphs): string {
  return clipWidth(displaySafe(s).replace(/ {2,}/g, ' '), max, g.ellipsis);
}

// ------------------------------------------------------------------ segments

function identity(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const out: Seg[] = [seg(o.show.kilamuVersion && m.kilamuVersion ? `[KILAMU v${m.kilamuVersion}]` : '[KILAMU]', 'brand')];
  if (o.show.git && m.git?.branch) {
    const g = m.git;
    let t = `${g.detached ? 'detached:' : 'branch:'}${clip(g.branch!, 40, o.glyphs)}`;
    if (g.changed) t += o.glyphs.dirty;
    if (g.ahead) t += ` ${o.glyphs.ahead}${g.ahead}`;
    if (g.behind) t += ` ${o.glyphs.behind}${g.behind}`;
    out.push(seg(t, g.changed ? 'warn' : 'accent'));
  }
  const n = m.native;
  if (o.show.git && n.workspace.gitWorktree) out.push(seg(`wt:${clip(n.workspace.gitWorktree, 24, o.glyphs)}`, 'dim'));
  if (o.preset !== 'minimal' && o.show.claudeVersion && n.claudeVersion) out.push(seg(`CC v${n.claudeVersion}`, 'dim'));
  return out;
}

function modelSegs(m: HudModel, o: Required<LayoutOptions>, minimal: boolean): Seg[] {
  const n = m.native;
  const out: Seg[] = [];
  if (!o.show.model) return out;
  const name = n.model.name ?? n.model.id;
  if (name) out.push(seg(minimal ? clip(name, 30, o.glyphs) : `Model: ${clip(name, 30, o.glyphs)}`));
  if (minimal) return out;
  if (o.show.effort) {
    if (n.effort) out.push(seg(`effort:${n.effort}`, n.effort === 'max' || n.effort === 'xhigh' ? 'accent' : 'plain'));
    else if (o.preset === 'full') out.push(seg('effort:n/a', 'dim'));
  }
  if (n.thinking !== null) out.push(seg(`thinking:${n.thinking ? 'on' : 'off'}`, n.thinking ? 'plain' : 'dim'));
  if (n.fastMode) out.push(seg('fast:on', 'accent'));
  return out;
}

function limitSegs(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  if (!o.show.usageLimits) return [];
  const { fiveHour, sevenDay, spend } = m.native.limits;
  const out: Seg[] = [];
  const one = (label: string, w: { usedPct: number; resetsAt: number | null }, max = 100) => {
    const left = countdown(w.resetsAt, m.nowMs);
    out.push(seg(`${label}:${bar(Math.min(w.usedPct, max), 8, o.glyphs)}${pct(w.usedPct)}${left ? `(${left})` : ''}`, healthTone(w.usedPct)));
  };
  if (fiveHour) one('5h', fiveHour);
  if (sevenDay) one('7d', sevenDay);
  if (spend) one('spend', spend);
  if (!out.length && o.preset === 'full') out.push(seg('limits:n/a', 'dim'));
  return out;
}

function sessionSegs(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const n = m.native;
  const out: Seg[] = [];
  if (o.show.sessionDuration && n.cost.durationMs !== null) out.push(seg(`session:${duration(n.cost.durationMs)}`));
  if (o.show.context) {
    const c = n.context;
    if (c.usedPct !== null) {
      const size = c.usedTokens !== null && c.size !== null ? ` ${tokens(c.usedTokens)}/${tokens(c.size)}` : c.size !== null ? ` /${tokens(c.size)}` : '';
      out.push(seg(`ctx:${bar(c.usedPct, 10, o.glyphs)}${pct(c.usedPct)}${size}`, healthTone(c.usedPct, 70, 85)));
    } else if (o.preset === 'full') out.push(seg('ctx:n/a', 'dim'));
  }
  if (o.show.cost && n.cost.usd !== null) out.push(seg(estUsd(n.cost.usd), 'dim'));
  if (o.show.cacheMetrics && n.cache?.hitRatio !== null && n.cache?.hitRatio !== undefined) {
    out.push(seg(`cache:${pct(n.cache.hitRatio * 100)}${o.preset === 'full' && n.cache.warm !== null ? (n.cache.warm ? ' warm' : ' cold') : ''}`, n.cache.hitRatio >= 0.7 ? 'good' : 'warn'));
  }
  return out;
}

function counterSegs(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const t = m.telemetry;
  const s = t.snapshot;
  if (!s || t.state !== 'on') {
    if (o.preset !== 'full') return [];
    const why = t.state === 'off' ? 'off (telemetry.enabled)' : t.state === 'uninitialized' ? 'n/a (kilamu init)' : 'n/a';
    return [seg(`counters:${why}`, 'dim')];
  }
  const g = o.glyphs;
  const out: Seg[] = [];
  if (o.show.toolCalls) {
    out.push(seg(`${g.tools}${s.tools.calls}`));
    if (s.tools.failed > 0) out.push(seg(`fail:${s.tools.failed}`, 'bad'));
  }
  if (o.show.skills) out.push(seg(`SKL:${s.skills.unique}`));
  if (o.show.mcp) out.push(seg(`MCP:${s.mcp.servers}`, s.mcp.failed > 0 ? 'warn' : 'plain'));
  if (o.show.subagents) {
    out.push(seg(`${g.agents}${s.subagents.active}`, s.subagents.active > 0 ? 'accent' : 'plain'));
    out.push(seg(`SUB:${s.subagents.total}`));
  }
  if (o.show.teams && (s.teammates.total > 0 || s.teammates.teams > 0)) out.push(seg(`TEAM:${s.teammates.active}/${s.teammates.total}`));
  if (o.show.hooks) out.push(seg(`HOOK:${s.hooks.unique}/${s.hooks.registered}`, s.hooks.failed > 0 ? 'warn' : 'plain'));
  return out;
}

function executionSegs(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const e = m.execution;
  if (!e || !o.show.taskProgress) return [];
  const verified = e.counts.VERIFIED ?? 0;
  const out: Seg[] = [
    seg(`exec:${clip(e.objective, o.preset === 'full' ? 48 : 32, o.glyphs)}`),
    seg(`TASK:${verified}/${e.total}`, verified === e.total && e.total > 0 ? 'good' : 'plain'),
  ];
  if (o.show.agents) out.push(seg(`AGT:${e.running.length}`, e.running.length ? 'accent' : 'plain'));
  if (e.blockers.length) out.push(seg(`blocked:${e.blockers.length}`, 'bad'));
  if (m.budgetPct !== null) out.push(seg(`budget:${pct(m.budgetPct)}`, m.budgetPct < 20 ? 'warn' : 'dim'));
  if (e.status !== 'ACTIVE') out.push(seg(e.status, e.status === 'FAILED' ? 'bad' : e.status === 'COMPLETED' ? 'good' : 'dim'));
  return out;
}

// ------------------------------------------------------------- full extras

function detailLines(m: HudModel, o: Required<LayoutOptions>): Seg[][] {
  const n = m.native;
  const lines: Seg[][] = [];
  const tok: Seg[] = [];
  const c = n.context;
  if (o.show.context && c.input !== null) tok.push(seg(`in:${tokens(c.input)}`));
  if (o.show.context && c.output !== null) tok.push(seg(`out:${tokens(c.output)}`));
  if (o.show.cacheMetrics && c.cacheRead !== null) tok.push(seg(`cache-read:${tokens(c.cacheRead)}`));
  if (o.show.cacheMetrics && c.cacheWrite !== null) tok.push(seg(`cache-write:${tokens(c.cacheWrite)}`));
  if (o.show.sessionDuration && n.cost.apiDurationMs !== null) tok.push(seg(`API:${duration(n.cost.apiDurationMs)}`, 'dim'));
  if (o.show.cost && (n.cost.linesAdded !== null || n.cost.linesRemoved !== null)) tok.push(seg(`+${n.cost.linesAdded ?? 0}/-${n.cost.linesRemoved ?? 0}`, 'dim'));
  if (tok.length) lines.push(tok);
  const s = m.telemetry.state === 'on' ? m.telemetry.snapshot : null;
  if (s) {
    const d: Seg[] = o.show.toolCalls ? [seg(`tools ${s.tools.calls} (${s.tools.ok} ok, ${s.tools.failed} failed)`)] : [];
    if (o.show.skills && s.skills.calls) d.push(seg(`skills ${s.skills.unique}/${s.skills.calls} calls`));
    if (o.show.mcp && s.mcp.calls) d.push(seg(`MCP ${s.mcp.servers} srv ${s.mcp.calls} calls${s.mcp.failed ? ` ${s.mcp.failed} err` : ''}`, s.mcp.failed ? 'warn' : 'plain'));
    if (o.show.hooks) d.push(seg(`hooks ${s.hooks.calls} runs${s.hooks.failed ? ` ${s.hooks.failed} failed` : ''}`, s.hooks.failed ? 'warn' : 'dim'));
    if (d.length) lines.push(d);
    const active: Seg[] = (o.show.subagents ? s.subagents.recent : [])
      .filter((a) => a.state === 'running')
      .slice(0, 3)
      .map((a) => seg(`${o.glyphs.dotOn} ${clip(a.type, 24, o.glyphs)} ${duration(m.nowMs - Date.parse(a.startedAt))}`, 'accent'));
    if (m.execution && o.show.agents) {
      for (const r of m.execution.running.slice(0, 3)) active.push(seg(`${o.glyphs.dotOn} ${clip(r.taskId, 16, o.glyphs)}:${r.role}`, 'accent'));
    }
    if (active.length) lines.push(active);
  }
  return lines;
}

// ------------------------------------------------------------------ layout

/** Break a line into rows at segment boundaries so no row exceeds `width`; a lone oversized segment is clipped. */
function wrap(line: Seg[], width: number | null, g: Glyphs): Seg[][] {
  if (!width || width <= 0) return [line];
  const rows: Seg[][] = [];
  let row: Seg[] = [];
  let used = 0;
  for (const s0 of line) {
    let s = s0;
    if (visibleWidth(s.text) > width) s = { ...s, text: clip(s.text, width, g) };
    const sw = visibleWidth(s.text);
    const add = row.length ? SEP.length + sw : sw;
    if (row.length && used + add > width) {
      rows.push(row);
      row = [s];
      used = sw;
    } else {
      row.push(s);
      used += add;
    }
  }
  if (row.length) rows.push(row);
  return rows;
}

function paintRow(row: Seg[], color: boolean): string {
  return row.map((s) => paint(s.text, s.tone, color)).join(paint(SEP, 'dim', color));
}

/** Render the statusline for a preset. Returns one string; rows are separated by `\n`. */
export function renderHud(m: HudModel, opts: LayoutOptions): string {
  const o: Required<LayoutOptions> = { show: ALL_SHOWN, ...opts };
  let lines: Seg[][];
  if (o.preset === 'minimal') {
    const one = [...identity(m, o).slice(0, 1), ...modelSegs(m, o, true)];
    const c = m.native.context.usedPct;
    if (o.show.context && c !== null) one.push(seg(`ctx:${pct(c)}`, healthTone(c, 70, 85)));
    const branch = identity(m, o)[1];
    if (branch) one.push(branch);
    lines = [one];
  } else {
    lines = [identity(m, o), modelSegs(m, o, false), limitSegs(m, o), sessionSegs(m, o), counterSegs(m, o), executionSegs(m, o)];
    if (o.preset === 'full') lines.push(...detailLines(m, o));
  }
  return lines
    .filter((l) => l.length > 0)
    .flatMap((l) => wrap(l, o.width, o.glyphs))
    .map((r) => paintRow(r, o.color))
    .join('\n');
}
