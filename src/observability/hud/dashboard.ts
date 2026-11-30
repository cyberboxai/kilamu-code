import { bar, countdown, duration, estUsd, pct, tokens } from './format.ts';
import type { HudModel } from './layout.ts';
import { clipWidth, displaySafe, healthTone, paint, visibleWidth, type Glyphs, type Tone } from './theme.ts';

/**
 * The session dashboard behind `kilamu hud show` (docs/HUD.md): views too tall for a statusline.
 * Pure. Values come only from the model; missing ones print `n/a`. Claude Code's fields come from the
 * last statusline refresh, so the view states how old they are.
 */

export const DASHBOARD_VIEWS = ['full', 'analytics', 'verbose'] as const;
export type DashboardView = (typeof DASHBOARD_VIEWS)[number];

export interface DashboardOptions {
  view: DashboardView;
  glyphs: Glyphs;
  color: boolean;
  /** Total width including the border; clamped to 44..100. */
  width: number;
  /** When Claude Code's statusline data was captured (epoch ms); null when none was captured. */
  nativeAt: number | null;
}

type Cell = [string, Tone?];
type Row = Cell[] | { section: string } | { rule: true } | { blank: true };

const na = 'n/a';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export type Health = 'HEALTHY' | 'WARNING' | 'CRITICAL';

/**
 * Deterministic health from observed values only: CRITICAL when context ≥ 90%, a usage window ≥ 95% or the
 * execution FAILED; WARNING when context ≥ 70%, a usage window ≥ 70%, tasks are blocked or a Kilamu hook
 * failed; HEALTHY otherwise.
 */
export function health(m: HudModel): { level: Health; reasons: string[] } {
  const crit: string[] = [];
  const warn: string[] = [];
  const ctx = m.native.context.usedPct;
  if (ctx !== null) (ctx >= 90 ? crit : ctx >= 70 ? warn : []).push(`context ${pct(ctx)}`);
  for (const [k, w] of [['5h', m.native.limits.fiveHour], ['7d', m.native.limits.sevenDay], ['spend', m.native.limits.spend]] as const) {
    if (w) (w.usedPct >= 95 ? crit : w.usedPct >= 70 ? warn : []).push(`${k} usage ${pct(w.usedPct)}`);
  }
  if (m.execution?.status === 'FAILED') crit.push('execution failed');
  if (m.execution?.blockers.length) warn.push(`${m.execution.blockers.length} task(s) blocked`);
  const s = m.telemetry.state === 'on' ? m.telemetry.snapshot : null;
  if (s?.hooks.failed) warn.push(`${s.hooks.failed} Kilamu hook failure(s)`);
  return crit.length ? { level: 'CRITICAL', reasons: [...crit, ...warn] } : warn.length ? { level: 'WARNING', reasons: warn } : { level: 'HEALTHY', reasons: [] };
}

function rows(m: HudModel, o: DashboardOptions): Row[] {
  const n = m.native;
  const g = o.glyphs;
  const s = m.telemetry.state === 'on' ? m.telemetry.snapshot : null;
  const r: Row[] = [];
  const kv = (k: string, v: string, tone: Tone = 'plain'): Cell[] => [[`${k}: `, 'dim'], [v, tone]];
  const two = (a: Cell[], b: Cell[]): Cell[] => [...a, ['   '], ...b];

  r.push(two(kv('Version', m.kilamuVersion ?? na), kv('Claude Code', n.claudeVersion ? `v${n.claudeVersion}` : na)));
  if (m.git?.branch) r.push(kv(m.git.detached ? 'Detached' : 'Branch', `${m.git.branch}${m.git.changed ? ` (${m.git.changed} changed)` : ''}${m.git.ahead ? ` ${g.ahead}${m.git.ahead}` : ''}${m.git.behind ? ` ${g.behind}${m.git.behind}` : ''}`, 'accent'));
  if (n.workspace.gitWorktree) r.push(kv('Worktree', n.workspace.gitWorktree));
  r.push(two(kv('Model', n.model.name ?? n.model.id ?? na), kv('Effort', n.effort ? n.effort.toUpperCase() : na)));
  r.push(two(kv('Thinking', n.thinking === null ? na : n.thinking ? 'ON' : 'OFF'), kv('Fast mode', n.fastMode === null ? na : n.fastMode ? 'ON' : 'OFF')));
  if (o.view === 'verbose') {
    if (n.model.id) r.push(kv('Model id', n.model.id, 'dim'));
    r.push(kv('Session', `${n.sessionName ? `${n.sessionName} · ` : ''}${n.sessionId ?? na}`, 'dim'));
  }

  r.push({ rule: true }, { section: 'USAGE' });
  const lim = n.limits;
  const win = (label: string, w: { usedPct: number; resetsAt: number | null } | null): Cell[] =>
    w ? [[`${label.padEnd(6)}`, 'dim'], [`${bar(w.usedPct, 10, g)} ${pct(w.usedPct).padStart(4)}`, healthTone(w.usedPct)], [`  reset ${countdown(w.resetsAt, m.nowMs) ?? na}`, 'dim']] : [[`${label.padEnd(6)}`, 'dim'], [na, 'dim']];
  r.push(win('5h', lim.fiveHour), win('7d', lim.sevenDay));
  if (lim.spend) r.push([...win('spend', lim.spend), ...(lim.spend.usedUsd !== null && lim.spend.limitUsd !== null ? [[` $${lim.spend.usedUsd.toFixed(2)}/$${lim.spend.limitUsd.toFixed(2)}`, 'dim'] as Cell] : [])]);

  r.push({ blank: true }, { section: 'CONTEXT' });
  const c = n.context;
  r.push(c.usedPct !== null
    ? [[`${bar(c.usedPct, 10, g)} ${pct(c.usedPct)}`, healthTone(c.usedPct, 70, 85)], [`   ${c.usedTokens !== null ? tokens(c.usedTokens) : na} / ${c.size !== null ? tokens(c.size) : na}`]]
    : [[na, 'dim']]);
  r.push(two(kv('Input', c.input !== null ? tokens(c.input) : na), two(kv('Output', c.output !== null ? tokens(c.output) : na), kv('Cache read', c.cacheRead !== null ? tokens(c.cacheRead) : na))));
  r.push(two(kv('Cache write', c.cacheWrite !== null ? tokens(c.cacheWrite) : na), kv('Cache hit', n.cache?.hitRatio !== null && n.cache?.hitRatio !== undefined ? `${pct(n.cache.hitRatio * 100)}${n.cache.warm === null ? '' : n.cache.warm ? ' (warm)' : ' (cold)'}` : na)));

  r.push({ rule: true }, { section: 'CURRENT SESSION' });
  r.push(two(kv('Duration', n.cost.durationMs !== null ? duration(n.cost.durationMs) : na), kv('Estimated cost', n.cost.usd !== null ? estUsd(n.cost.usd) : na)));
  if (!s) {
    r.push([[m.telemetry.state === 'uninitialized' ? 'Session counters: n/a (run `kilamu init` in this project)' : m.telemetry.state === 'off' ? 'Session counters: off (telemetry.enabled is false)' : 'Session counters: unavailable', 'dim']]);
  } else {
    r.push(two(kv('Tools', String(s.tools.calls)), two(kv('Successful', String(s.tools.ok)), kv('Failed', String(s.tools.failed), s.tools.failed ? 'warn' : 'plain'))));
    r.push(two(kv('Skills', `${s.skills.unique} used`), kv('MCP', `${s.mcp.servers} server(s), ${s.mcp.calls} call(s)${s.mcp.failed ? `, ${s.mcp.failed} failed` : ''}`)));
    r.push(two(kv('Subagents', `${s.subagents.active} active / ${s.subagents.total} spawned`), kv('Teammates', s.teammates.total ? `${s.teammates.active} active / ${s.teammates.total}` : '0 seen')));
    r.push(kv('Kilamu hooks', `${s.hooks.unique}/${s.hooks.registered} triggered, ${s.hooks.calls} run(s)${s.hooks.failed ? `, ${s.hooks.failed} failed` : ''}`, s.hooks.failed ? 'warn' : 'plain'));
  }

  const e = m.execution;
  if (e) {
    r.push({ rule: true }, { section: 'KILAMU EXECUTION' });
    r.push(kv('Objective', e.objective));
    const verified = e.counts.VERIFIED ?? 0;
    r.push(two(kv('Tasks', `${verified} / ${e.total} verified`, verified === e.total && e.total > 0 ? 'good' : 'plain'), two(kv('Blocked', String(e.blockers.length), e.blockers.length ? 'bad' : 'plain'), kv('Mode', e.mode))));
    if (m.budgetPct !== null) r.push(kv('Budget left', pct(m.budgetPct), m.budgetPct < 20 ? 'warn' : 'plain'));
    if (e.next) r.push(kv('Next', e.next));
  }

  const agents: Cell[][] = [];
  for (const a of s?.subagents.recent ?? []) {
    const running = a.state === 'running';
    const time = running ? duration(m.nowMs - Date.parse(a.startedAt)) : a.durationMs !== null ? duration(a.durationMs) : '';
    agents.push([[`${running ? g.dotOn : g.dotOff} `, running ? 'accent' : 'dim'], [a.type], [`  ${running ? 'running' : a.state}${time ? ` ${time}` : ''}${a.model ? ` · ${a.model}` : ''}`, 'dim']]);
  }
  for (const t of e?.running ?? []) agents.push([[`${g.dotOn} `, 'accent'], [`${t.taskId} ${t.role}`], [`  ${t.title}`, 'dim']]);
  for (const t of s?.teammates.recent ?? []) agents.push([[`${t.state === 'active' ? g.dotOn : g.dotOff} `, t.state === 'active' ? 'accent' : 'dim'], [`teammate ${t.name}`], [`  ${t.state}${t.team ? ` · ${t.team}` : ''}`, 'dim']]);
  if (agents.length) {
    r.push({ rule: true }, { section: 'AGENTS' });
    r.push(...agents.slice(0, o.view === 'full' ? 6 : 12));
  }

  if (o.view !== 'full') {
    r.push({ rule: true }, { section: 'ANALYTICS' });
    r.push(two(kv('API time', n.cost.apiDurationMs !== null ? duration(n.cost.apiDurationMs) : na), kv('Lines', n.cost.linesAdded !== null || n.cost.linesRemoved !== null ? `+${n.cost.linesAdded ?? 0} / -${n.cost.linesRemoved ?? 0}` : na)));
    if (s) {
      r.push(two(kv('Avg tool time', finite(s.tools.avgDurationMs) ? `${s.tools.avgDurationMs} ms` : na), kv('Avg subagent time', finite(s.subagents.avgDurationMs) ? duration(s.subagents.avgDurationMs) : na)));
      r.push(two(kv('Success rate', s.tools.calls ? pct((s.tools.ok / s.tools.calls) * 100) : na), kv('Compactions', String(s.session?.compactions ?? 0))));
      if (s.tools.top.length) r.push(kv('Top tools', s.tools.top.map((t) => `${t.name} ${t.calls}${t.failed ? ` (${t.failed}✗)` : ''}`).join(', ')));
      if (s.skills.last || s.mcp.lastServer) r.push(two(kv('Last skill', s.skills.last ?? na), kv('Last MCP server', s.mcp.lastServer ?? na)));
      r.push(two(kv('Native tasks', `${s.tasks.completed} / ${s.tasks.total} completed`), kv('Resumes', String(s.session?.resumes ?? 0))));
    }
  }
  if (o.view === 'verbose' && s?.session) {
    r.push({ rule: true }, { section: 'TELEMETRY' });
    r.push(two(kv('Events', String(s.session.events)), kv('First event', new Date(s.session.firstAt).toLocaleString())));
    r.push(kv('Last event', new Date(s.session.lastAt).toLocaleString()));
    r.push([['Counters are MEASURED from hooks; Claude Code fields are PLATFORM_REPORTED; cost is its estimate.', 'dim']]);
  }
  return r;
}

function fit(cells: Cell[], inner: number, g: Glyphs): Cell[] {
  const out: Cell[] = [];
  let used = 0;
  for (const [raw, tone] of cells) {
    const t = displaySafe(raw); // every cell, whatever its source
    const w = visibleWidth(t);
    if (used + w <= inner) {
      out.push([t, tone]);
      used += w;
      continue;
    }
    if (inner - used > visibleWidth(g.ellipsis)) out.push([clipWidth(t, inner - used, g.ellipsis), tone]);
    break;
  }
  return out;
}

/** Render the dashboard as lines. */
export function renderDashboard(m: HudModel, o: DashboardOptions): string[] {
  const g = o.glyphs;
  const b = g.box;
  const width = Math.max(44, Math.min(100, o.width));
  const inner = width - 4;
  const p = (s: string, tone: Tone = 'plain') => paint(s, tone, o.color);
  const title = ' KILAMU CODE ';
  const left = Math.floor((width - 2 - title.length) / 2);
  const out = [p(`${b.tl}${b.h.repeat(left)}`, 'dim') + p(title, 'brand') + p(`${b.h.repeat(width - 2 - left - title.length)}${b.tr}`, 'dim')];
  const line = (cells: Cell[]) => {
    const fitted = fit(cells, inner, g);
    const used = fitted.reduce((a, [t]) => a + visibleWidth(t), 0);
    out.push(`${p(b.v, 'dim')} ${fitted.map(([t, tone]) => p(t, tone ?? 'plain')).join('')}${' '.repeat(Math.max(0, inner - used))} ${p(b.v, 'dim')}`);
  };
  for (const row of rows(m, o)) {
    if ('rule' in row) out.push(p(`${b.lj}${b.h.repeat(width - 2)}${b.rj}`, 'dim'));
    else if ('section' in row) line([[row.section, 'brand']]);
    else if ('blank' in row) line([]);
    else line(row);
  }
  const h = health(m);
  out.push(p(`${b.lj}${b.h.repeat(width - 2)}${b.rj}`, 'dim'));
  line([['SYSTEM STATUS: ', 'dim'], [h.level, h.level === 'HEALTHY' ? 'good' : h.level === 'WARNING' ? 'warn' : 'bad'], [h.reasons.length ? `  (${h.reasons.join(', ')})` : '', 'dim']]);
  const age = o.nativeAt === null ? 'no statusline data captured yet (install the HUD: kilamu statusline install)' : `Claude Code data as of ${duration(Math.max(0, m.nowMs - o.nativeAt))} ago`;
  line([[age, 'dim']]);
  out.push(p(`${b.bl}${b.h.repeat(width - 2)}${b.br}`, 'dim'));
  return out;
}
