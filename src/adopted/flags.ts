/*
 * Third-party provenance (THIRD_PARTY_NOTICES.md):
 *   Source: ecc, https://github.com/affaan-m/ecc, scripts/lib/hook-flags.js
 *   Commit: 4adeee6732a12d1540f49a4d50a38ce8c97f9a53
 *   Copyright (c) 2026 Affaan Mustafa. MIT licence.
 *   Modifications: ported to TypeScript; settings come from the Kilamu project config (adopted.*) instead of
 *   ecc/setup.json; KILAMU_* environment names; the environment can only narrow (never enable) the checks;
 *   off by default; dropped the managed-config reader and diagnostic printer.
 */
import { ADOPTED_PROFILES, type AdoptedConfig } from '../core/config.ts';

export type Profile = (typeof ADOPTED_PROFILES)[number];
export type Decision = 'allow' | 'ask' | 'deny';

/** Profiles each adopted check runs in. A check missing here never runs. */
export const CHECK_PROFILES: Readonly<Record<string, readonly Profile[]>> = {
  'no-verify': ['minimal', 'standard', 'strict'],
  'config-protection': ['standard', 'strict'],
};

export function parseBoolean(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const v = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return fallback;
}

export function normalizeId(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * Effective settings: the project config, narrowed by the environment.
 * KILAMU_ADOPTED=off disables everything, KILAMU_DISABLED_HOOKS="a,b" skips checks,
 * KILAMU_HOOK_PROFILE picks a valid profile. Nothing in the environment can turn a check on
 * when the config leaves `adopted.enabled` false.
 */
export function resolveSettings(config: AdoptedConfig, env: NodeJS.ProcessEnv = process.env): AdoptedConfig {
  const enabled = config.enabled && parseBoolean(env.KILAMU_ADOPTED, true);
  const envProfile = normalizeId(env.KILAMU_HOOK_PROFILE);
  const profile = (ADOPTED_PROFILES as readonly string[]).includes(envProfile) ? (envProfile as Profile) : config.profile;
  const disabled = new Set(config.disabled.map(normalizeId));
  for (const id of String(env.KILAMU_DISABLED_HOOKS ?? '').split(',').map(normalizeId).filter(Boolean)) disabled.add(id);
  return { enabled, profile, disabled: [...disabled], loopLock: config.loopLock && parseBoolean(env.KILAMU_ADOPTED, true) };
}

export function isCheckEnabled(id: string, s: AdoptedConfig): boolean {
  const key = normalizeId(id);
  return s.enabled && !s.disabled.includes(key) && (CHECK_PROFILES[key]?.includes(s.profile) ?? false);
}

export interface CheckResult {
  decision: Exclude<Decision, 'allow'>;
  rule: string;
  reason: string;
}

export interface AdoptedCheck {
  id: string;
  run(tool: string, input: Record<string, unknown>, ctx: { root: string }): CheckResult | null;
}

/** Run every enabled check; the strongest result wins (deny over ask). Strict turns ask into deny. */
export function decide(checks: readonly AdoptedCheck[], tool: string, input: Record<string, unknown>, ctx: { root: string }, s: AdoptedConfig): CheckResult | null {
  let best: CheckResult | null = null;
  for (const c of checks) {
    if (!isCheckEnabled(c.id, s)) continue;
    const r = c.run(tool, input, ctx);
    if (r && (!best || (r.decision === 'deny' && best.decision === 'ask'))) best = r;
  }
  if (best && s.profile === 'strict') best = { ...best, decision: 'deny' };
  return best;
}
