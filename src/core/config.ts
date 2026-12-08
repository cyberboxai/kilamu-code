import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { writeFileAtomic } from './fsx.ts';
import { KilamuError } from './errors.ts';
import type { ModelAlias, TaskClass } from './types.ts';
import { userConfigDir, type ProjectPaths } from './paths.ts';
import { join } from 'node:path';

/**
 * Project configuration lives in .kilamu/config.json. Defaults favour safe,
 * resource-efficient execution (directive §20). Nothing here is written unless
 * the user runs `kilamu config set` or `kilamu init`.
 */
export interface KilamuConfig {
  version: 1;
  execution: {
    /** 'auto' lets the mode selector decide; otherwise force a mode. */
    mode: 'auto' | 'SINGLE' | 'SUBAGENT' | 'TEAM';
    maxParallelAgents: number;
    maxRetries: number;
    /** Wall-clock cap per task attempt in minutes: a RUNNING task past it is flagged to stop and report. */
    maxTaskMinutes: number;
    /** Default execution budget in estimated tokens. */
    defaultBudgetTokens: number;
    /** Fraction of budget reserved for verification. */
    verificationReserve: number;
  };
  context: {
    defaultBudgetTokens: number;
    maxFileBytes: number;
    /** Compress large Bash outputs through the PostToolUse hook (opt-in). */
    compressToolOutput: boolean;
    compressThresholdChars: number;
    /** Record Read tool calls per session through the PostToolUse hook (opt-in, record only; ADR-017). */
    trackReads: boolean;
  };
  models: Record<TaskClass, ModelAlias>;
  verification: {
    defaultTimeoutSec: number;
  };
  indexing: {
    maxFiles: number;
    respectGitignore: boolean;
    /**
     * Tree-sitter parsers for TS/JS and Python (ADR-019): 'auto' downloads the pinned runtime and grammars
     * on first use and falls back to the heuristic extractors when unavailable; 'off' never downloads.
     * The KILAMU_TREESITTER environment variable overrides it.
     */
    treeSitter: 'auto' | 'off';
  };
  memory: {
    /** Minimum confidence required to promote to a reusable pattern. */
    promotionConfidence: number;
  };
  hints: {
    /**
     * At session start with no ACTIVE execution, tell the model which Kilamu commands the user can start
     * (about 100 tokens, ESTIMATED as chars/4). Off by default: Kilamu's skills are slash commands the user starts,
     * so the model needs no standing instructions about them.
     */
    sessionStart: boolean;
  };
  telemetry: {
    /**
     * Record session telemetry (tool calls, skills, MCP, subagents, teammates, Kilamu hooks) from
     * Claude Code hook events into the local database for the HUD (docs/SESSION_TELEMETRY.md).
     * Local only; tool inputs and outputs are never stored (a failed call keeps a redacted one-line error summary).
     */
    enabled: boolean;
    /** Telemetry of sessions with no activity for this many days is deleted at session start. */
    retentionDays: number;
  };
  /** Kilamu HUD (statusline). Also settable per user in <user config dir>/config.json (docs/HUD.md). */
  hud: HudConfig;
  /** Terminal Intelligence: session messages and `kilamu hud log` (docs/VERBOSITY_CONFIGURATION.md). Also user-scope. */
  terminal: TerminalConfig;
  /**
   * Switches for the Python capability scripts (read by scripts/kilamu_common.py): repo map, post edit
   * checks hook, triage and compact output runner. Each one does nothing when its flag is false.
   */
  features: {
    repomap: boolean;
    checks_hook: boolean;
    triage: boolean;
    compact_output: boolean;
    /** Opt-in capabilities adopted from oh-my-claudecode and ecc as ideas, no code was copied (docs/adoption/ADOPTION.md). Default false. */
    evidence_gate: boolean;
    fresh_review: boolean;
    install_manifest: boolean;
    config_scan: boolean;
    preflight: boolean;
    session_save: boolean;
    loop_lock: boolean;
  };
  /** Settings of the adopted capabilities. The defaults keep the behaviour from before they existed. */
  policies: {
    /** Which Kilamu hooks may run after `kilamu init`: none, minimal (guard), core (safety and execution lifecycle), full (all). */
    hookProfile: (typeof HOOK_PROFILES)[number];
    /** Pre-flight scan of planned Bash commands: advisory (context only) or ask (ask the user on a high finding). */
    preflightMode: 'advisory' | 'ask';
    /** Lowest severity that makes `kilamu-scan` exit non-zero. */
    scanFailOn: 'high' | 'medium' | 'low' | 'never';
    /** Evidence gate: most recorded runs per acceptance criterion. */
    evidenceMaxRuns: number;
  };
  /**
   * Components adopted from OMC and ECC (ADOPTION.md, THIRD_PARTY_NOTICES.md). Everything is off until
   * enabled here; with the defaults Kilamu behaves exactly as before.
   */
  adopted: AdoptedConfig;
}

export const ADOPTED_PROFILES = ['minimal', 'standard', 'strict'] as const;

export interface AdoptedConfig {
  /** Run the adopted PreToolUse checks (hooks/adopted-pretool.sh). */
  enabled: boolean;
  /** minimal: git hook bypass only; standard: plus linter config protection; strict: all checks, and ask becomes deny. */
  profile: (typeof ADOPTED_PROFILES)[number];
  /** Check ids to skip even when the profile includes them (e.g. ["config-protection"]). */
  disabled: string[];
  /** Allow `kilamu loop acquire|heartbeat|release|status`: one orchestrator loop per worktree. */
  loopLock: boolean;
}

export const HOOK_PROFILES = ['none', 'minimal', 'core', 'full'] as const;

export const VERBOSITY_LEVELS = ['quiet', 'normal', 'verbose', 'debug'] as const;

export interface TerminalConfig {
  verbosity: (typeof VERBOSITY_LEVELS)[number];
  timestamps: boolean;
  colors: boolean;
  glyphs: (typeof GLYPH_SETTINGS)[number];
  /** Summarise runs of repeated tool calls into one line. */
  groupRepeated: boolean;
}

export const HUD_PRESETS = ['minimal', 'focused', 'full'] as const;
export const GLYPH_SETTINGS = ['auto', 'emoji', 'unicode', 'ascii'] as const;

export interface HudConfig {
  /** Statusline layout. `kilamu hud show` also offers analytics and verbose views. */
  preset: (typeof HUD_PRESETS)[number];
  /** Counter and bar glyphs: auto-detected, or forced. */
  glyphs: (typeof GLYPH_SETTINGS)[number];
  /** ANSI colours (NO_COLOR always disables them). */
  colors: boolean;
  /** Seconds a git probe result is reused; 0 probes on every refresh. */
  gitTtlSec: number;
  /**
   * Written as `statusLine.refreshInterval` by `kilamu statusline install`; 0 leaves refreshing to Claude
   * Code's events (which pause while subagents run). Each refresh starts one Node process.
   */
  refreshIntervalSec: number;
  show: {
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
  };
}

export const DEFAULT_CONFIG: KilamuConfig = {
  version: 1,
  execution: {
    mode: 'auto',
    maxParallelAgents: 3,
    maxRetries: 1,
    maxTaskMinutes: 60,
    defaultBudgetTokens: 400_000,
    verificationReserve: 0.15,
  },
  context: {
    defaultBudgetTokens: 8_000,
    maxFileBytes: 1_000_000,
    compressToolOutput: false,
    compressThresholdChars: 20_000,
    trackReads: false,
  },
  models: {
    classification: 'haiku',
    discovery: 'haiku',
    summarization: 'haiku',
    research: 'sonnet',
    implementation: 'sonnet',
    debugging: 'sonnet',
    architecture: 'opus',
    security: 'opus',
    verification: 'sonnet',
  },
  verification: {
    defaultTimeoutSec: 600,
  },
  indexing: {
    maxFiles: 50_000,
    respectGitignore: true,
    treeSitter: 'auto',
  },
  memory: {
    promotionConfidence: 0.8,
  },
  hints: {
    sessionStart: false,
  },
  telemetry: {
    enabled: true,
    retentionDays: 30,
  },
  features: {
    repomap: true,
    checks_hook: true,
    triage: true,
    compact_output: true,
    evidence_gate: false,
    fresh_review: false,
    install_manifest: false,
    config_scan: false,
    preflight: false,
    session_save: false,
    loop_lock: false,
  },
  policies: {
    hookProfile: 'full',
    preflightMode: 'advisory',
    scanFailOn: 'high',
    evidenceMaxRuns: 5,
  },
  hud: {
    preset: 'focused',
    glyphs: 'auto',
    colors: true,
    gitTtlSec: 5,
    refreshIntervalSec: 15,
    show: {
      kilamuVersion: true, claudeVersion: true, git: true, model: true, effort: true, context: true, usageLimits: true,
      sessionDuration: true, cost: true, cacheMetrics: true, toolCalls: true, skills: true, mcp: true, subagents: true,
      teams: true, hooks: true, agents: true, taskProgress: true,
    },
  },
  terminal: {
    verbosity: 'normal',
    timestamps: true,
    colors: true,
    glyphs: 'auto',
    groupRepeated: true,
  },
  adopted: {
    enabled: false,
    profile: 'standard',
    disabled: [],
    loopLock: false,
  },
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Deep-merge user overrides onto defaults; unknown keys are rejected. */
function merge(base: Record<string, unknown>, over: Record<string, unknown>, path: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (!(k in base)) throw new KilamuError('CONFIG_INVALID', `Unknown config key: ${JSON.stringify(`${path}${k}`.slice(0, 80))}${k === 'allowedPrograms' ? ' (verification programs are configured only in the user-scope verification.json — see SECURITY.md)' : ''}`);
    const b = base[k];
    if (isPlainObject(b)) {
      if (!isPlainObject(v)) throw new KilamuError('CONFIG_INVALID', `Config key ${path}${k} must be an object`);
      out[k] = merge(b, v, `${path}${k}.`);
    } else {
      if (typeof v !== typeof b || Array.isArray(v) !== Array.isArray(b)) {
        throw new KilamuError('CONFIG_INVALID', `Config key ${path}${k} must be ${Array.isArray(b) ? 'an array' : typeof b}`);
      }
      out[k] = v;
    }
  }
  return out;
}

function validate(c: KilamuConfig): KilamuConfig {
  const e = c.execution;
  if (!Number.isInteger(e.maxParallelAgents) || e.maxParallelAgents < 1 || e.maxParallelAgents > 8) {
    throw new KilamuError('CONFIG_INVALID', 'execution.maxParallelAgents must be an integer 1..8');
  }
  if (!Number.isInteger(e.maxRetries) || e.maxRetries < 0 || e.maxRetries > 5) {
    throw new KilamuError('CONFIG_INVALID', 'execution.maxRetries must be an integer 0..5');
  }
  if (!Number.isInteger(e.maxTaskMinutes) || e.maxTaskMinutes < 1 || e.maxTaskMinutes > 1_440) {
    throw new KilamuError('CONFIG_INVALID', 'execution.maxTaskMinutes must be an integer 1..1440');
  }
  if (e.verificationReserve < 0 || e.verificationReserve > 0.5) {
    throw new KilamuError('CONFIG_INVALID', 'execution.verificationReserve must be within 0..0.5');
  }
  if (!['auto', 'SINGLE', 'SUBAGENT', 'TEAM'].includes(e.mode)) throw new KilamuError('CONFIG_INVALID', 'execution.mode invalid');
  if (!['auto', 'off'].includes(c.indexing.treeSitter)) throw new KilamuError('CONFIG_INVALID', 'indexing.treeSitter must be "auto" or "off"');
  const ranges: Array<[string, number, number, number]> = [
    ['execution.defaultBudgetTokens', e.defaultBudgetTokens, 1_000, 50_000_000],
    ['context.defaultBudgetTokens', c.context.defaultBudgetTokens, 500, 200_000],
    ['context.maxFileBytes', c.context.maxFileBytes, 1_000, 50_000_000],
    ['context.compressThresholdChars', c.context.compressThresholdChars, 1_000, 10_000_000],
    ['verification.defaultTimeoutSec', c.verification.defaultTimeoutSec, 1, 7_200],
    ['indexing.maxFiles', c.indexing.maxFiles, 1, 1_000_000],
    ['telemetry.retentionDays', c.telemetry.retentionDays, 1, 3_650],
    ['hud.gitTtlSec', c.hud.gitTtlSec, 0, 3_600],
    ['hud.refreshIntervalSec', c.hud.refreshIntervalSec, 0, 3_600],
  ];
  for (const [k, v, min, max] of ranges) {
    if (!Number.isFinite(v) || v < min || v > max) throw new KilamuError('CONFIG_INVALID', `${k} must be within ${min}..${max}`);
  }
  validateHud(c.hud);
  validateTerminal(c.terminal);
  validatePolicies(c.policies);
  validateAdopted(c.adopted);
  if (!(c.memory.promotionConfidence >= 0 && c.memory.promotionConfidence <= 1)) throw new KilamuError('CONFIG_INVALID', 'memory.promotionConfidence must be within 0..1');
  for (const [k, v] of Object.entries(c.models)) {
    if (!['haiku', 'sonnet', 'opus', 'fable', 'inherit'].includes(v)) throw new KilamuError('CONFIG_INVALID', `models.${k} invalid: ${v}`);
  }
  return c;
}

function validateHud(h: HudConfig): void {
  if (!(HUD_PRESETS as readonly string[]).includes(h.preset)) throw new KilamuError('CONFIG_INVALID', `hud.preset must be one of ${HUD_PRESETS.join(', ')}`);
  if (!(GLYPH_SETTINGS as readonly string[]).includes(h.glyphs)) throw new KilamuError('CONFIG_INVALID', `hud.glyphs must be one of ${GLYPH_SETTINGS.join(', ')}`);
  for (const [k, v] of [['hud.gitTtlSec', h.gitTtlSec], ['hud.refreshIntervalSec', h.refreshIntervalSec]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > 3_600) throw new KilamuError('CONFIG_INVALID', `${k} must be an integer 0..3600`);
  }
}

function validatePolicies(p: KilamuConfig['policies']): void {
  if (!(HOOK_PROFILES as readonly string[]).includes(p.hookProfile)) throw new KilamuError('CONFIG_INVALID', `policies.hookProfile must be one of ${HOOK_PROFILES.join(', ')}`);
  if (!['advisory', 'ask'].includes(p.preflightMode)) throw new KilamuError('CONFIG_INVALID', 'policies.preflightMode must be "advisory" or "ask"');
  if (!['high', 'medium', 'low', 'never'].includes(p.scanFailOn)) throw new KilamuError('CONFIG_INVALID', 'policies.scanFailOn must be one of high, medium, low, never');
  if (!Number.isInteger(p.evidenceMaxRuns) || p.evidenceMaxRuns < 1 || p.evidenceMaxRuns > 50) throw new KilamuError('CONFIG_INVALID', 'policies.evidenceMaxRuns must be an integer 1..50');
}

function validateAdopted(a: AdoptedConfig): void {
  if (!(ADOPTED_PROFILES as readonly string[]).includes(a.profile)) throw new KilamuError('CONFIG_INVALID', `adopted.profile must be one of ${ADOPTED_PROFILES.join(', ')}`);
  if (!a.disabled.every((id) => typeof id === 'string' && /^[a-z0-9-]{1,64}$/.test(id))) throw new KilamuError('CONFIG_INVALID', 'adopted.disabled must list check ids (lowercase letters, digits, dashes)');
}

function validateTerminal(t: TerminalConfig): void {
  if (!(VERBOSITY_LEVELS as readonly string[]).includes(t.verbosity)) throw new KilamuError('CONFIG_INVALID', `terminal.verbosity must be one of ${VERBOSITY_LEVELS.join(', ')}`);
  if (!(GLYPH_SETTINGS as readonly string[]).includes(t.glyphs)) throw new KilamuError('CONFIG_INVALID', `terminal.glyphs must be one of ${GLYPH_SETTINGS.join(', ')}`);
}

/** User-scope settings file (HUD preferences that apply in every project). */
export function userConfigFile(): string {
  return join(userConfigDir(), 'config.json');
}

/** Sections a user-scope config.json may set; everything else stays per project. */
export const USER_SCOPE_SECTIONS = ['hud', 'terminal'] as const;

function readRawObject(file: string): Record<string, unknown> | null {
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new KilamuError('CONFIG_INVALID', `Cannot parse ${file}: ${(e as Error).message}`);
  }
  if (!isPlainObject(raw)) throw new KilamuError('CONFIG_INVALID', `${file} must be an object`);
  return raw;
}

type UserSection = (typeof USER_SCOPE_SECTIONS)[number];

function checkUserKeys(user: Record<string, unknown>): void {
  for (const k of Object.keys(user)) {
    if (k !== 'version' && !(USER_SCOPE_SECTIONS as readonly string[]).includes(k)) throw new KilamuError('CONFIG_INVALID', `Unknown user config key: ${JSON.stringify(k.slice(0, 80))} (only ${USER_SCOPE_SECTIONS.join(', ')})`);
  }
}

/**
 * A user-scopable section: defaults, then the user-scope file, then the project's own keys (when the
 * project is initialised; pass null otherwise). Each layer is validated; an invalid one throws CONFIG_INVALID.
 */
function resolveSection<K extends UserSection>(section: K, paths: ProjectPaths | null): KilamuConfig[K] {
  let out = structuredClone(DEFAULT_CONFIG[section]) as unknown as Record<string, unknown>;
  const user = readRawObject(userConfigFile());
  if (user) {
    checkUserKeys(user);
    if (user[section] !== undefined) {
      if (!isPlainObject(user[section])) throw new KilamuError('CONFIG_INVALID', `user config ${section} must be an object`);
      out = merge(out, user[section] as Record<string, unknown>, `${section}.`);
    }
  }
  const project = paths ? readRawObject(paths.configFile) : null;
  if (project?.[section] !== undefined) {
    if (!isPlainObject(project[section])) throw new KilamuError('CONFIG_INVALID', `Config key ${section} must be an object`);
    out = merge(out, project[section] as Record<string, unknown>, `${section}.`);
  }
  if (section === 'hud') validateHud(out as unknown as HudConfig);
  else validateTerminal(out as unknown as TerminalConfig);
  return out as unknown as KilamuConfig[K];
}

/** HUD settings: defaults → user file → project (only when initialised). */
export function resolveHudConfig(paths: ProjectPaths | null): HudConfig {
  return resolveSection('hud', paths);
}

/** Terminal Intelligence settings: defaults → user file → project (only when initialised). */
export function resolveTerminalConfig(paths: ProjectPaths | null): TerminalConfig {
  return resolveSection('terminal', paths);
}

/**
 * Set a dotted key in the user-scope config.json (only `hud.*` and `terminal.*`), validated before the
 * atomic write. The file is private to the user (0600 in a 0700 directory).
 */
export function setUserConfigValue(dotted: string, rawValue: string): void {
  const keys = dotted.split('.');
  if (!(USER_SCOPE_SECTIONS as readonly string[]).includes(keys[0]!) || keys.length < 2) {
    throw new KilamuError('CONFIG_INVALID', `Only ${USER_SCOPE_SECTIONS.map((x) => `${x}.*`).join(' and ')} can be set at user scope`);
  }
  if (keys.some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) throw new KilamuError('CONFIG_INVALID', 'Illegal key');
  const file = userConfigFile();
  const current = readRawObject(file) ?? { version: 1 };
  checkUserKeys(current);
  let value: unknown;
  try {
    value = JSON.parse(rawValue);
  } catch {
    value = rawValue;
  }
  let node = current;
  for (const k of keys.slice(0, -1)) {
    if (!isPlainObject(node[k])) node[k] = {};
    node = node[k] as Record<string, unknown>;
  }
  node[keys[keys.length - 1]!] = value;
  // Validate exactly what will be written, layered on the defaults.
  for (const section of USER_SCOPE_SECTIONS) {
    if (current[section] === undefined) continue;
    if (!isPlainObject(current[section])) throw new KilamuError('CONFIG_INVALID', `${section} must be an object`);
    const merged = merge(structuredClone(DEFAULT_CONFIG[section]) as unknown as Record<string, unknown>, current[section] as Record<string, unknown>, `${section}.`);
    if (section === 'hud') validateHud(merged as unknown as HudConfig);
    else validateTerminal(merged as unknown as TerminalConfig);
  }
  mkdirSync(userConfigDir(), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600, refuseSymlinkTarget: true });
}

export function loadConfig(paths: ProjectPaths): KilamuConfig {
  if (!existsSync(paths.configFile)) return structuredClone(DEFAULT_CONFIG);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(paths.configFile, 'utf8'));
  } catch (e) {
    throw new KilamuError('CONFIG_INVALID', `Cannot parse ${paths.configFile}: ${(e as Error).message}`);
  }
  if (!isPlainObject(raw)) throw new KilamuError('CONFIG_INVALID', 'config.json must be an object');
  const merged = merge(structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>, raw, '');
  return validate(merged as unknown as KilamuConfig);
}

/** Set a dotted key (e.g. "execution.maxParallelAgents") with a JSON-parsed value. Atomic write. */
export function setConfigValue(paths: ProjectPaths, dotted: string, rawValue: string): KilamuConfig {
  const current: Record<string, unknown> = existsSync(paths.configFile)
    ? (JSON.parse(readFileSync(paths.configFile, 'utf8')) as Record<string, unknown>)
    : { version: 1 };
  let value: unknown;
  try {
    value = JSON.parse(rawValue);
  } catch {
    value = rawValue;
  }
  const keys = dotted.split('.');
  let node = current;
  for (const k of keys.slice(0, -1)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new KilamuError('CONFIG_INVALID', 'Illegal key');
    if (!isPlainObject(node[k])) node[k] = {};
    node = node[k] as Record<string, unknown>;
  }
  const last = keys[keys.length - 1]!;
  if (last === '__proto__' || last === 'constructor' || last === 'prototype') throw new KilamuError('CONFIG_INVALID', 'Illegal key');
  node[last] = value;
  // Validate before persisting.
  const merged = validate(merge(structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>, current, '') as unknown as KilamuConfig);
  writeFileAtomic(paths.configFile, `${JSON.stringify(current, null, 2)}\n`, { refuseSymlinkTarget: true });
  return merged;
}
