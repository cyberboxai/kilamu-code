import type { HudState } from '../../core/types.ts';
import type { TelemetrySnapshot } from '../session-telemetry/store.ts';
import { bar, countdown, duration, estUsd, pct, tokens } from './format.ts';
import type { GitInfo } from './git.ts';
import type { NativeStatus } from './native.ts';
import { clipWidth, displaySafe, paint, usageTone, visibleWidth, type Glyphs, type Tone } from './theme.ts';

/**
 * Pure statusline renderer (no I/O). The `focused` (default) and `full` presets start with the same three
 * lines, in this order (docs/HUD.md):
 *
 *   1. identity and git       `[KILAMU v0.1.0] branch:main +2 !3 ?1 ↑1`   (fields separated by a space)
 *   2. model, limits, session `Model: … | effort:… | … | cache:99%`      (fields separated by ` | `)
 *   3. activity counters      `🔧235 | fail:2 | … | HOOK:3/12` (+ `TEAM:` once a teammate was observed)
 *
 * then, while a Kilamu execution exists, `exec: | TASK: | AGT: | blocked: | budget:`; `full` adds the latest
 * request's tokens, a counters detail row and the running agents. `minimal` is one line.
 *
 * Every value comes from the model passed in. A value that is not available is shown as `?` (`n/a` for
 * the usage limits and outside a git repository), never estimated; Claude Code's own cost estimate
 * carries `~`. A line wider than the terminal loses whole fields from its right end; a field is never
 * cut, except a lone first field wider than the terminal. Metric sources: docs/STATUSLINE_DATA_SOURCES.md.
 */

export type StatuslinePreset = 'minimal' | 'focused' | 'full';

export type { GitInfo } from './git.ts';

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
  /** Usable columns; null = unknown (fields are never dropped). */
  width: number | null;
  show?: ShowFlags;
}

interface Seg {
  text: string;
  tone: Tone;
}

/** Every segment is sanitised here, so no source (objective, branch, model name, ...) can print control sequences. */
const seg = (text: string, tone: Tone = 'plain'): Seg => ({ text: displaySafe(text).replace(/ {2,}/g, ' '), tone });
/** Field separator on lines 2 and 3; line 1 separates its fields with a single space. */
const SEP = ' | ';
const SPACE = ' ';
/** Shown for a value that could not be obtained. */
const UNKNOWN = '?';
/** Longest branch name shown, in cells, including the trailing ellipsis. */
export const BRANCH_MAX = 24;

function clip(s: string, max: number, g: Glyphs): string {
  return clipWidth(displaySafe(s).replace(/ {2,}/g, ' '), max, g.ellipsis);
}

// ------------------------------------------------------------------ line 1

/** Git state symbols after the branch, each its own field; zero counts are hidden; `✓` alone when clean and in sync. */
function gitSymbols(g: GitInfo, gl: Glyphs): Seg[] {
  // Not measured (a project Kilamu does not trust: only .git/HEAD was read): no symbols, and no ✓ either.
  if (g.staged === null || g.modified === null || g.untracked === null || g.conflicts === null || g.stashes === null) return [];
  const counts: Array<[string, number | null, Tone]> = [
    [gl.staged, g.staged, 'warn'], [gl.modified, g.modified, 'warn'], [gl.untracked, g.untracked, 'warn'],
    [gl.ahead, g.ahead, 'warn'], [gl.behind, g.behind, 'warn'], [gl.conflict, g.conflicts, 'bad'], [gl.stash, g.stashes, 'warn'],
  ];
  const shown = counts.filter(([, n]) => n !== null && n > 0);
  if (!shown.length) return [seg(gl.clean, 'good')];
  return shown.map(([sym, n, tone]) => seg(`${sym}${n}`, tone));
}

function line1(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const out: Seg[] = [seg(o.show.kilamuVersion ? `[KILAMU v${m.kilamuVersion ?? UNKNOWN}]` : '[KILAMU]', 'brand')];
  if (!o.show.git) return out;
  const g = m.git;
  if (!g) return [...out, seg('branch:n/a', 'dim')];
  const name = g.branch === null ? UNKNOWN : g.detached ? `@${g.branch}` : clipWidth(displaySafe(g.branch), BRANCH_MAX, o.glyphs.ellipsis);
  return [...out, seg(`branch:${name}`, 'accent'), ...gitSymbols(g, o.glyphs)];
}

// ------------------------------------------------------------------ line 2

/** `5h:[████░░░░]49%(9m)`; `5h:n/a` without rate-limit data. */
function usageWindow(label: string, w: { usedPct: number; resetsAt: number | null } | null, m: HudModel, g: Glyphs): Seg {
  if (!w) return seg(`${label}:n/a`, 'dim');
  const p = Math.round(w.usedPct);
  return seg(`${label}:${bar(w.usedPct, 8, g)}${pct(p)}(${countdown(w.resetsAt, m.nowMs) ?? UNKNOWN})`, usageTone(p));
}

/** Cache read tokens / total input tokens (input + cache write + cache read) of the latest request, 0..100; null when unknown. */
export function cacheReadShare(c: NativeStatus['context']): number | null {
  // All three counts must be reported: treating a missing one as 0 would invent a share.
  if (c.input === null || c.cacheWrite === null || c.cacheRead === null || c.usedTokens === null || c.usedTokens <= 0) return null;
  return (c.cacheRead / c.usedTokens) * 100;
}

function line2(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const n = m.native;
  const g = o.glyphs;
  const out: Seg[] = [];
  if (o.show.model) out.push(seg(`Model: ${n.model.name ?? n.model.id ?? UNKNOWN}`));
  if (o.show.effort) out.push(seg(`effort:${n.effort ?? UNKNOWN}`));
  if (o.show.model) out.push(seg(`thinking:${n.thinking === null ? UNKNOWN : n.thinking ? 'on' : 'off'}`));
  if (o.show.usageLimits) out.push(usageWindow('5h', n.limits.fiveHour, m, g), usageWindow('7d', n.limits.sevenDay, m, g));
  if (o.show.sessionDuration) out.push(seg(`session:${n.cost.durationMs === null ? UNKNOWN : duration(n.cost.durationMs)}`));
  if (o.show.context) {
    const c = n.context;
    if (c.usedPct === null) out.push(seg(`ctx:${UNKNOWN}`));
    else {
      const p = Math.round(c.usedPct);
      const used = `${c.usedTokens === null ? UNKNOWN : tokens(c.usedTokens)}/${c.size === null ? UNKNOWN : tokens(c.size)}`;
      out.push(seg(`ctx:${bar(c.usedPct, 10, g)}${pct(p)} ${used}`, usageTone(p)));
    }
  }
  if (o.show.cost) out.push(seg(n.cost.usd === null ? `~$${UNKNOWN}` : estUsd(n.cost.usd)));
  if (o.show.cacheMetrics) {
    const share = cacheReadShare(n.context);
    out.push(seg(`cache:${share === null ? UNKNOWN : pct(share)}`));
  }
  return out;
}

// ------------------------------------------------------------------ line 3

function line3(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const s = m.telemetry.state === 'on' ? m.telemetry.snapshot : null;
  const v = (n: number | undefined): string => (n === undefined ? UNKNOWN : String(n));
  const g = o.glyphs;
  const out: Seg[] = [];
  if (o.show.toolCalls) {
    out.push(seg(`${g.tools}${v(s?.tools.calls)}`));
    out.push(seg(`fail:${v(s?.tools.failed)}`, s && s.tools.failed > 0 ? 'bad' : 'plain'));
  }
  if (o.show.skills) out.push(seg(`SKL:${v(s?.skills.calls)}`));
  if (o.show.mcp) out.push(seg(`MCP:${v(s?.mcp.calls)}`));
  if (o.show.subagents) out.push(seg(`${g.agents}${v(s?.subagents.active)}`), seg(`SUB:${v(s?.subagents.total)}`));
  if (o.show.hooks) out.push(seg(`HOOK:${v(s?.hooks.unique)}/${v(s?.hooks.registered)}`));
  // Last, so the seven fields above keep their order (and TEAM is the first to go on a narrow terminal).
  if (o.show.teams && s && (s.teammates.total > 0 || s.teammates.teams > 0)) out.push(seg(`TEAM:${s.teammates.active}/${s.teammates.total}`));
  return out;
}

// ------------------------------------------------------------- execution

/** The Kilamu execution line: only while an execution exists (never `?`: no execution means no line). */
function executionLine(m: HudModel, o: Required<LayoutOptions>): Seg[] {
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

/** `full` only: the latest request's tokens, API time and lines changed; a counters detail row; the running agents. */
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

// ------------------------------------------------------------- minimal

/** `minimal`: `[KILAMU v0.1.0] | Opus 5.5 | ctx:38% | branch:main +2 !3` (the branch and its symbols are one field). */
function minimalLine(m: HudModel, o: Required<LayoutOptions>): Seg[] {
  const id = line1(m, o);
  const out: Seg[] = [id[0]!];
  if (o.show.model) out.push(seg(m.native.model.name ?? m.native.model.id ?? UNKNOWN));
  if (o.show.context) {
    const c = m.native.context.usedPct;
    out.push(c === null ? seg(`ctx:${UNKNOWN}`) : seg(`ctx:${pct(Math.round(c))}`, usageTone(Math.round(c))));
  }
  if (id.length > 1) out.push(seg(id.slice(1).map((x) => x.text).join(SPACE), id[1]!.tone));
  return out;
}

// ------------------------------------------------------------------ layout

/**
 * Fit a line to `width` by dropping whole fields from its right end. Only a first field that alone is
 * wider than the terminal is cut (with the ellipsis), so the line never overflows.
 */
function fit(line: Seg[], sep: string, width: number | null, g: Glyphs): Seg[] {
  if (!width || width <= 0 || !line.length) return line;
  const out: Seg[] = [];
  let used = 0;
  for (const s of line) {
    const add = (out.length ? sep.length : 0) + visibleWidth(s.text);
    if (used + add > width) break;
    out.push(s);
    used += add;
  }
  if (!out.length) out.push({ ...line[0]!, text: clipWidth(line[0]!.text, width, g.ellipsis) });
  return out;
}

function paintRow(row: Seg[], sep: string, color: boolean): string {
  return row.map((s) => paint(s.text, s.tone, color)).join(sep === SPACE ? SPACE : paint(sep, 'dim', color));
}

/** Render the statusline; lines are joined by `\n` (a line whose every field `hud.show` hides is left out). */
export function renderHud(m: HudModel, opts: LayoutOptions): string {
  const o: Required<LayoutOptions> = { show: ALL_SHOWN, ...opts };
  const lines: Array<[Seg[], string]> = o.preset === 'minimal'
    ? [[minimalLine(m, o), SEP]]
    : [
      [line1(m, o), SPACE], [line2(m, o), SEP], [line3(m, o), SEP], [executionLine(m, o), SEP],
      ...(o.preset === 'full' ? detailLines(m, o).map((l): [Seg[], string] => [l, SEP]) : []),
    ];
  return lines
    .filter(([l]) => l.length > 0)
    .map(([l, sep]) => paintRow(fit(l, sep, o.width, o.glyphs), sep, o.color))
    .join('\n');
}
