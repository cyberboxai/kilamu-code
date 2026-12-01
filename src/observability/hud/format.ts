import type { Glyphs } from './theme.ts';

/** `[███░░░░░░░]` for a consumed share 0..100 (clamped); `width` cells inside the brackets. */
export function bar(pct: number, width: number, g: Glyphs): string {
  const p = Math.max(0, Math.min(100, pct));
  const full = Math.round((p / 100) * width);
  return `[${g.barFull.repeat(full)}${g.barEmpty.repeat(width - full)}]`;
}

export function pct(n: number): string {
  return `${Math.round(n)}%`;
}

/** Elapsed duration: `45s`, `42m`, `8h14m`, `3d2h`. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d${h % 24}h`;
}

/** Time until `resetsAtMs` from `nowMs` (`2h25m`, `2d11h`, `now`); null when unknown. */
export function countdown(resetsAtMs: number | null, nowMs: number): string | null {
  if (resetsAtMs === null) return null;
  const left = resetsAtMs - nowMs;
  if (left <= 0) return 'now';
  return duration(left);
}

/** `950`, `12.3K`, `1.2M`. */
export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

/** Claude Code's client-side cost estimate: always shown with `~`, never as an invoice. */
export function estUsd(n: number): string {
  // Round to cents first, so 9.996 is `~$10` (whole dollars from 10), not `~$10.00`.
  const cents = Math.round(n * 100) / 100;
  return `~$${cents < 10 ? cents.toFixed(2) : cents.toFixed(0)}`;
}
