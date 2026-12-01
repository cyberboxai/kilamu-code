/**
 * Terminal rendering capabilities for the HUD and the terminal logger: colour and glyph set.
 *
 * Glyph modes:
 *  - `emoji`   🔧 and 🤖 counters, Unicode bars and box drawing
 *  - `unicode` Unicode bars, dots and box drawing, text labels instead of emoji
 *  - `ascii`   7-bit only, for restricted terminals
 * `auto` picks `ascii` where Unicode is unlikely to render (TERM=linux or dumb, a non-UTF-8 locale, the
 * legacy Windows console), `unicode` inside tmux/screen (emoji width differs between the multiplexer
 * and the terminal, which misaligns lines), and `emoji` otherwise.
 */

export type GlyphMode = 'emoji' | 'unicode' | 'ascii';
export type GlyphSetting = GlyphMode | 'auto';
export type Tone = 'brand' | 'good' | 'warn' | 'bad' | 'dim' | 'accent' | 'plain';

export interface Glyphs {
  mode: GlyphMode;
  barFull: string;
  barEmpty: string;
  tools: string;
  agents: string;
  dotOn: string;
  dotOff: string;
  ellipsis: string;
  dirty: string;
  /** Git state symbols on the statusline's first line (docs/HUD.md, Git symbols). */
  staged: string;
  modified: string;
  untracked: string;
  ahead: string;
  behind: string;
  conflict: string;
  stash: string;
  clean: string;
  box: { tl: string; tr: string; bl: string; br: string; h: string; v: string; lj: string; rj: string };
}

const UNICODE_BOX = { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│', lj: '├', rj: '┤' };
const ASCII_BOX = { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|', lj: '+', rj: '+' };
const GIT_UNICODE = { staged: '+', modified: '!', untracked: '?', ahead: '↑', behind: '↓', conflict: '=', stash: '$', clean: '✓' };
/** ASCII has no arrows; `^`/`v` keep ahead/behind distinct from `+` (staged). */
const GIT_ASCII = { staged: '+', modified: '!', untracked: '?', ahead: '^', behind: 'v', conflict: '=', stash: '$', clean: 'ok' };

export const GLYPHS: Record<GlyphMode, Glyphs> = {
  emoji: { mode: 'emoji', barFull: '█', barEmpty: '░', tools: '🔧', agents: '🤖', dotOn: '●', dotOff: '○', ellipsis: '…', dirty: '*', ...GIT_UNICODE, box: UNICODE_BOX },
  unicode: { mode: 'unicode', barFull: '█', barEmpty: '░', tools: 'tools:', agents: 'active:', dotOn: '●', dotOff: '○', ellipsis: '…', dirty: '*', ...GIT_UNICODE, box: UNICODE_BOX },
  ascii: { mode: 'ascii', barFull: '#', barEmpty: '-', tools: 'tools:', agents: 'active:', dotOn: '*', dotOff: 'o', ellipsis: '...', dirty: '*', ...GIT_ASCII, box: ASCII_BOX },
};

type Env = Record<string, string | undefined>;

/** Resolve `auto` from the environment Claude Code passes to the statusline/hook process. */
export function detectGlyphMode(env: Env = process.env, platform: string = process.platform): GlyphMode {
  const term = (env.TERM ?? '').toLowerCase();
  if (term === 'dumb' || term === 'linux') return 'ascii';
  if (platform === 'win32') {
    // Windows Terminal, VS Code and ConEmu render Unicode; the legacy console host often does not.
    if (!env.WT_SESSION && !env.TERM_PROGRAM && !env.ConEmuANSI) return 'ascii';
  } else {
    const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
    if (locale && !/utf-?8/i.test(locale)) return 'ascii';
  }
  if (env.TMUX || term.startsWith('screen')) return 'unicode';
  return 'emoji';
}

export function resolveGlyphs(setting: GlyphSetting, env: Env = process.env, platform: string = process.platform): Glyphs {
  return GLYPHS[setting === 'auto' ? detectGlyphMode(env, platform) : setting];
}

/** NO_COLOR (no-color.org) always wins; FORCE_COLOR=0 also disables; otherwise the config decides. */
export function resolveColor(configColors: boolean, env: Env = process.env): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR === '0') return false;
  return configColors;
}

const ANSI: Record<Tone, string> = { brand: '1;32', good: '32', warn: '33', bad: '31', dim: '2', accent: '36', plain: '' };

export function paint(s: string, tone: Tone, color: boolean): string {
  const code = ANSI[tone];
  return color && code && s ? `\u001b[${code}m${s}\u001b[0m` : s;
}

/** Health tone for a consumed share: amber from `warn`, red from `bad`. */
export function healthTone(pct: number | null, warn = 70, bad = 90): Tone {
  if (pct === null) return 'dim';
  return pct >= bad ? 'bad' : pct >= warn ? 'warn' : 'good';
}

/** Statusline usage colour (bars and their percentage): green below 60, yellow from 60 to 85, red above 85. */
export function usageTone(pct: number): Tone {
  return pct > 85 ? 'bad' : pct >= 60 ? 'warn' : 'good';
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*m/g;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/**
 * Text that is safe to print: control characters (ESC opens terminal sequences; C1 U+009B does on its
 * own), line breaks and bidi overrides become spaces. Every string the HUD prints goes through this,
 * whatever its source, so an objective or a branch name cannot inject terminal sequences.
 */
export function displaySafe(s: string): string {
  return s.replace(UNSAFE, ' ');
}

const ZERO_WIDTH = /^[\p{Mn}\p{Me}\u200b-\u200d\ufe0e\ufe0f]$/u;
const WIDE = /^[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]$/u;

function charWidth(ch: string): number {
  if (ZERO_WIDTH.test(ch)) return 0;
  return WIDE.test(ch) || ch.codePointAt(0)! >= 0x20000 ? 2 : 1;
}

/** Visible width: ANSI codes and combining marks are zero-width; emoji and East Asian wide characters take two cells. */
export function visibleWidth(s: string): number {
  let w = 0;
  let prev = 0;
  for (const ch of s.replace(ANSI_RE, '')) {
    // A text-default symbol followed by U+FE0F (❤️, ✔️) is drawn as a two-cell emoji.
    if (ch === '\ufe0f' && prev === 1) {
      w += 1;
      prev = 2;
      continue;
    }
    prev = charWidth(ch);
    w += prev;
  }
  return w;
}

/** Cut plain text to `max` cells by code point (never inside a surrogate pair), ending with `ellipsis`. */
export function clipWidth(s: string, max: number, ellipsis: string): string {
  if (visibleWidth(s) <= max) return s;
  if (max <= visibleWidth(ellipsis)) return [...ellipsis].slice(0, Math.max(0, max)).join('');
  const room = max - visibleWidth(ellipsis);
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = visibleWidth(out + ch) - w;
    if (w + cw > room) break;
    out += ch;
    w += cw;
  }
  return `${out}${ellipsis}`;
}
