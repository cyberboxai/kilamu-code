import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, loadConfig } from '../../../src/core/config.ts';
import { projectPaths } from '../../../src/core/paths.ts';

/** The capability flags read by scripts/kilamu_common.py must be accepted by the engine's strict config loader. */
describe('config features (capability flags)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kilamu-features-'));
    mkdirSync(join(root, '.kilamu'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const write = (v: unknown) => writeFileSync(join(root, '.kilamu', 'config.json'), JSON.stringify(v));

  const OPT_IN = { evidence_gate: false, fresh_review: false, install_manifest: false, config_scan: false, preflight: false, session_save: false, loop_lock: false };
  it('defaults the four capability flags to true and every adopted capability to false', () => {
    expect(DEFAULT_CONFIG.features).toEqual({ repomap: true, checks_hook: true, triage: true, compact_output: true, ...OPT_IN });
  });
  it('loads a project config that switches one flag off and keeps the others', () => {
    write({ version: 1, features: { checks_hook: false } });
    expect(loadConfig(projectPaths(root)).features).toEqual({ repomap: true, checks_hook: false, triage: true, compact_output: true, ...OPT_IN });
  });
  it('turns an adopted capability on only when the config says so', () => {
    write({ version: 1, features: { preflight: true } });
    expect(loadConfig(projectPaths(root)).features.preflight).toBe(true);
    expect(loadConfig(projectPaths(root)).features.loop_lock).toBe(false);
  });
  it('defaults the policies to the behaviour before they existed and validates them', () => {
    expect(DEFAULT_CONFIG.policies).toEqual({ hookProfile: 'full', preflightMode: 'advisory', scanFailOn: 'high', evidenceMaxRuns: 5 });
    write({ version: 1, policies: { hookProfile: 'none' } });
    expect(loadConfig(projectPaths(root)).policies.hookProfile).toBe('none');
    write({ version: 1, policies: { hookProfile: 'strict' } });
    expect(() => loadConfig(projectPaths(root))).toThrow(/hookProfile/);
    write({ version: 1, policies: { evidenceMaxRuns: 0 } });
    expect(() => loadConfig(projectPaths(root))).toThrow(/evidenceMaxRuns/);
    write({ version: 1, policies: { scanFailOn: 'critical' } });
    expect(() => loadConfig(projectPaths(root))).toThrow(/scanFailOn/);
  });
  it('rejects unknown feature keys and non boolean values', () => {
    write({ version: 1, features: { nope: true } });
    expect(() => loadConfig(projectPaths(root))).toThrow(/Unknown config key/);
    write({ version: 1, features: { repomap: 'no' } });
    expect(() => loadConfig(projectPaths(root))).toThrow(/must be boolean/);
  });
});
