import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectCapabilities, renderDoctor } from '../../../src/observability/doctor.ts';
import { EventLog } from '../../../src/observability/events.ts';
import { openRuntime, type Runtime } from '../../../src/runtime.ts';

describe('EventLog', () => {
  let root: string;
  let rt: Runtime;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kil-obs-'));
    rt = openRuntime({ root, create: true });
  });
  afterEach(() => {
    rt.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('emits, tails in order and redacts secrets', () => {
    const log = new EventLog(rt.db);
    log.emit('a', { n: 1 }, { executionId: 'x1' });
    log.emit('b', { token: 'ghp_' + 'a'.repeat(36), password: 'supersecretvalue' }, { executionId: 'x1', taskId: 'T1', level: 'warn' });
    log.emit('c', {}, { executionId: 'x2' });
    const t = log.tail({ executionId: 'x1', limit: 10 });
    expect(t.map((r) => r.type)).toEqual(['a', 'b']);
    expect(t[1]).toMatchObject({ level: 'warn', taskId: 'T1' });
    const dump = JSON.stringify(t[1]?.data);
    expect(dump).toContain('REDACTED');
    expect(dump).not.toContain('supersecretvalue');
    expect(log.tail({ limit: 2 }).map((r) => r.type)).toEqual(['b', 'c']);
  });
});

describe('doctor', () => {
  it('collects a sane capability report', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kil-doc-'));
    try {
      const r = await collectCapabilities(root);
      expect(r.nodeVersion).toBe(process.versions.node);
      expect(r.nodeSupported).toBe(true);
      expect(r.sqliteAvailable).toBe(true);
      expect(r.fts5Available).toBe(true);
      expect(typeof r.git).toBe('boolean');
      expect(typeof r.agentTeams.available).toBe('boolean');
      expect(r.agentTeams.note).toMatch(/never enables/);
      const text = renderDoctor(r, [{ name: 'db', status: 'ok', detail: 'fine' }]);
      expect(text).toContain('node:sqlite');
      expect(text).toContain('[ok  ] db: fine');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
