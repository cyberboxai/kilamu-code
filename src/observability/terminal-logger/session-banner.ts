import type { Verbosity } from './entries.ts';
import { safe } from './entries.ts';

/**
 * The message Kilamu shows the user when a session starts (Claude Code's hook `systemMessage`, which the
 * user sees and the model does not act on). Shown on startup and resume only, never after /compact or
 * /clear, so it is not repeated during a session. Built only from facts passed in.
 */
export interface BannerFacts {
  source: string;
  verbosity: Verbosity;
  version: string | null;
  telemetry: 'on' | 'off';
  /** Kilamu hooks enabled by the current config. */
  hooks: number;
  preset: string;
  statuslineInstalled: boolean;
  execution: null | { objective: string; verified: number; total: number; running: number; blocked: number };
  reconciled: number;
}

export function sessionBanner(f: BannerFacts): string | null {
  if (f.source !== 'startup' && f.source !== 'resume') return null;
  const exec = f.execution;
  const execLine = exec ? `execution "${safe(exec.objective, 60)}": ${exec.verified}/${exec.total} verified${exec.running ? `, ${exec.running} running` : ''}${exec.blocked ? `, ${exec.blocked} blocked` : ''}` : null;
  const recovery = f.reconciled ? `${f.reconciled} interrupted task(s) reconciled: verify before redoing` : null;
  const name = `Kilamu Code${f.version ? ` v${f.version}` : ''}`;
  if (f.verbosity === 'quiet') return recovery ? `${name}: ${recovery}` : null;
  if (f.verbosity === 'normal') {
    return [name, `telemetry ${f.telemetry}`, execLine ?? 'no active execution', recovery, 'kilamu hud show'].filter(Boolean).join(' · ');
  }
  return [
    `${name} (${f.source === 'resume' ? 'resumed' : 'started'})`,
    `Telemetry ${f.telemetry}${f.telemetry === 'on' ? ` · ${f.hooks} Kilamu hooks enabled` : ''} · HUD preset ${f.preset}${f.statuslineInstalled ? '' : ' (statusline not installed: kilamu hud setup)'}`,
    execLine ? `Execution: ${execLine.replace(/^execution /, '')}` : 'Execution: none active',
    ...(recovery ? [`Recovery: ${recovery}`] : []),
    'Dashboard: kilamu hud show · Activity: kilamu hud log',
  ].join('\n');
}
