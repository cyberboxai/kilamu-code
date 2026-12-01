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

  it('defaults every flag to true', () => {
    expect(DEFAULT_CONFIG.features).toEqual({ repomap: true, checks_hook: true, triage: true, compact_output: true });
  });
  it('loads a project config that switches one flag off and keeps the others', () => {
    write({ version: 1, features: { checks_hook: false } });
    expect(loadConfig(projectPaths(root)).features).toEqual({ repomap: true, checks_hook: false, triage: true, compact_output: true });
  });
  it('rejects unknown feature keys and non boolean values', () => {
    write({ version: 1, features: { nope: true } });
    expect(() => loadConfig(projectPaths(root))).toThrow(/Unknown config key/);
    write({ version: 1, features: { repomap: 'no' } });
    expect(() => loadConfig(projectPaths(root))).toThrow(/must be boolean/);
  });
});
