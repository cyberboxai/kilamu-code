import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const audit = (root: string) => spawnSync('python3', ['-I', join(ROOT, 'scripts', 'check_notices.py'), '--root', root], { encoding: 'utf8' });

describe('A5 notice audit (scripts/check_notices.py)', () => {
  let fx: string;
  beforeEach(() => {
    fx = mkdtempSync(join(tmpdir(), 'kilamu-notices-'));
    cpSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), join(fx, 'THIRD_PARTY_NOTICES.md'));
    cpSync(join(ROOT, 'src', 'adopted'), join(fx, 'src', 'adopted'), { recursive: true });
  });
  afterEach(() => rmSync(fx, { recursive: true, force: true }));

  it('passes on this repository', () => {
    const r = audit(ROOT);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('passes on an unchanged copy of the adopted files', () => {
    expect(audit(fx).status).toBe(0);
  });

  it('fails when a copied file loses its provenance header', () => {
    const f = join(fx, 'src', 'adopted', 'config-protection.ts');
    writeFileSync(f, readFileSync(f, 'utf8').replace('Third-party provenance', 'Provenance'));
    const r = audit(fx);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/config-protection\.ts: header lacks the provenance header/);
  });

  it('fails when a header has no row in THIRD_PARTY_NOTICES.md', () => {
    const n = join(fx, 'THIRD_PARTY_NOTICES.md');
    writeFileSync(n, readFileSync(n, 'utf8').split('\n').filter((l) => !l.startsWith('| `src/adopted/loop-lock.ts`')).join('\n'));
    expect(audit(fx).stderr).toMatch(/loop-lock\.ts: has a provenance header but no row/);
  });

  it('fails when the MIT licence text of a source is removed', () => {
    const n = join(fx, 'THIRD_PARTY_NOTICES.md');
    writeFileSync(n, readFileSync(n, 'utf8').replace(/## ecc[\s\S]*?(?=## oh-my-claudecode)/, '## ecc\n\nsee upstream\n\n'));
    expect(audit(fx).stderr).toMatch(/no MIT licence section for repository "ecc"/);
  });

  it('fails when a file names a source project without a header or an idea-only statement', () => {
    mkdirSync(join(fx, 'hooks'), { recursive: true });
    writeFileSync(join(fx, 'hooks', 'x.sh'), '# ported from affaan-m/ecc\n');
    expect(audit(fx).stderr).toMatch(/hooks\/x\.sh: names a source project/);
  });
});
