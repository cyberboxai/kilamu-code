import { paint, visibleWidth, type Glyphs } from '../hud/theme.ts';
import { VERBOSITY_RANK, type LogEntry, type Verbosity } from './entries.ts';

export interface RenderLogOptions {
  verbosity: Verbosity;
  color: boolean;
  timestamps: boolean;
  /** Summarise runs of grouped entries (tool calls) into one line. */
  groupRepeated: boolean;
  glyphs: Glyphs;
  /** Wrap long lines with a hanging indent; null = no wrapping. */
  width: number | null;
  /** Local time zone formatter; injectable for tests. */
  clock?: (iso: string) => string;
}

/** Entries within this window of each other are summarised together. */
export const GROUP_WINDOW_MS = 30_000;

function hhmmss(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '--:--:--' : d.toLocaleTimeString('en-GB', { hour12: false });
}

/** Keep entries the verbosity shows, oldest first. */
export function filterByVerbosity(entries: LogEntry[], v: Verbosity): LogEntry[] {
  return entries.filter((e) => VERBOSITY_RANK[e.level] <= VERBOSITY_RANK[v]);
}

/**
 * Summarise consecutive successful grouped entries (same group key, within GROUP_WINDOW_MS) into one
 * entry: "6 tool calls: Bash 4, Read 2". A failure is never folded into a summary: it ends the run and
 * keeps its own line with its error.
 */
export function groupEntries(entries: LogEntry[]): LogEntry[] {
  const out: LogEntry[] = [];
  let run: LogEntry[] = [];
  const flush = () => {
    if (run.length === 0) return;
    if (run.length === 1) out.push(run[0]!);
    else {
      const counts = new Map<string, number>();
      let failed = 0;
      for (const e of run) {
        counts.set(e.group!.label, (counts.get(e.group!.label) ?? 0) + 1);
        if (e.group!.failed) failed++;
      }
      const parts = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([k, n]) => `${k} ${n}`);
      const more = counts.size > 5 ? `, +${counts.size - 5} more` : '';
      const last = run[run.length - 1]!;
      const noun = last.tag === 'MCP' ? 'MCP call' : 'tool call';
      out.push({ id: last.id, at: last.at, level: last.level, tag: last.tag, text: `${run.length} ${noun}s: ${parts.join(', ')}${more}`, tone: failed ? 'warn' : 'plain' });
    }
    run = [];
  };
  for (const e of entries) {
    const prev = run[run.length - 1];
    if (e.group?.failed) {
      flush();
      out.push(e);
      continue;
    }
    if (e.group && prev && prev.group!.key === e.group.key && Date.parse(e.at) - Date.parse(prev.at) <= GROUP_WINDOW_MS) {
      run.push(e);
      continue;
    }
    flush();
    if (e.group) run.push(e);
    else out.push(e);
  }
  flush();
  return out;
}

function wrapLine(prefix: string, text: string, width: number | null): string[] {
  if (!width || visibleWidth(prefix) + visibleWidth(text) <= width) return [prefix + text];
  const indentWidth = Math.min(visibleWidth(prefix), Math.max(0, width - 20));
  const indent = ' '.repeat(indentWidth);
  const room = Math.max(1, width - indentWidth);
  // Words longer than a line (paths, MCP tool names) are cut into line-sized pieces.
  const words = text.split(' ').flatMap((w) => {
    const parts: string[] = [];
    let rest = [...w];
    while (rest.length > room) {
      parts.push(rest.slice(0, room).join(''));
      rest = rest.slice(room);
    }
    parts.push(rest.join(''));
    return parts;
  });
  const rows: string[] = [];
  let cur = prefix;
  let fresh = true;
  for (const word of words) {
    const candidate = fresh ? cur + word : `${cur} ${word}`;
    if (visibleWidth(candidate) > width && !fresh) {
      rows.push(cur);
      cur = indent + word;
    } else cur = candidate;
    fresh = false;
  }
  rows.push(cur);
  return rows;
}

/** Render entries as terminal lines: `[16:31:12] [AGENT] Explore started`. */
export function renderLog(entries: LogEntry[], o: RenderLogOptions): string[] {
  const shown = filterByVerbosity(entries, o.verbosity);
  const list = o.groupRepeated && o.verbosity !== 'debug' ? groupEntries(shown) : shown;
  const clock = o.clock ?? hhmmss;
  const lines: string[] = [];
  for (const e of list) {
    const ts = o.timestamps ? `${paint(`[${clock(e.at)}]`, 'dim', o.color)} ` : '';
    const tag = `${paint(`[${e.tag}]`, e.tone === 'bad' ? 'bad' : e.tone === 'warn' ? 'warn' : 'accent', o.color)} `;
    const debugId = o.verbosity === 'debug' ? paint(` {${e.id}}`, 'dim', o.color) : '';
    const plainPrefix = `${o.timestamps ? `[${clock(e.at)}] ` : ''}[${e.tag}] `;
    const rows = wrapLine(plainPrefix, e.text, o.width);
    rows.forEach((r, i) => {
      const body = i === 0 ? r.slice(plainPrefix.length) : r;
      lines.push(i === 0 ? `${ts}${tag}${paint(body, e.tone === 'dim' ? 'dim' : e.tone === 'bad' ? 'bad' : 'plain', o.color)}${i === rows.length - 1 ? debugId : ''}` : paint(body, e.tone === 'dim' ? 'dim' : 'plain', o.color));
    });
  }
  return lines;
}
