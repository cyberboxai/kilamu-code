import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agentFiles, parseFrontmatter, readJson, ROOT, skillFiles, toolsOf } from './lib.ts';

/**
 * Characterization checks (Phase 1 safety net): what loads today must keep loading after every change.
 * Static reads plus local hook processes in an untrusted temp project. No model calls, no network.
 */
const KNOWN_TOOLS = new Set(['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Agent', 'Task']);
const MODELS = new Set(['haiku', 'sonnet', 'opus', 'fable', 'inherit']);

describe('characterization: agents', () => {
  it.each(agentFiles().map((a) => [basename(a.path), a] as const))('%s has valid frontmatter', (file, a) => {
    expect(a.frontmatter.name).toBe(file.replace(/\.md$/, ''));
    expect(a.frontmatter.description?.length ?? 0).toBeGreaterThan(20);
    expect(MODELS.has(a.frontmatter.model ?? '')).toBe(true);
    const tools = toolsOf(a);
    expect(tools.length).toBeGreaterThan(0);
    for (const t of tools) expect(KNOWN_TOOLS.has(t), `${file}: unknown tool ${t}`).toBe(true);
    expect(a.body.trim().length).toBeGreaterThan(50);
  });
});

describe('characterization: skills (commands)', () => {
  it.each(skillFiles().map((s) => [basename(dirname(s.path)), s] as const))('%s loads', (dir, s) => {
    expect(s.frontmatter.name).toBe(dir);
    expect(s.frontmatter.description?.length ?? 0).toBeGreaterThan(20);
    expect(s.body.trim().length).toBeGreaterThan(50);
  });
});

describe('characterization: manifests and hooks config', () => {
  it('plugin.json and marketplace.json are valid JSON naming Kilamu Code', () => {
    const plugin = readJson('.claude-plugin/plugin.json') as { name: string; displayName: string };
    expect(plugin.name).toBe('kilamu-code');
    expect(plugin.displayName).toBe('Kilamu Code');
    expect(readJson('.claude-plugin/marketplace.json')).toBeTypeOf('object');
  });

  it('hooks.json is valid and every referenced script exists and is executable', () => {
    for (const cmd of hookCommands()) {
      const path = /"\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/.exec(cmd.command)?.[1];
      expect(path, cmd.command).toBeTruthy();
      expect(existsSync(join(ROOT, path!))).toBe(true);
      if (process.platform !== 'win32') accessSync(join(ROOT, path!), constants.X_OK);
    }
  });
});

interface HookCmd { event: string; command: string }
function hookCommands(): HookCmd[] {
  const cfg = readJson('hooks/hooks.json') as { hooks: Record<string, Array<{ hooks: Array<{ type: string; command: string }> }>> };
  const out: HookCmd[] = [];
  for (const [event, groups] of Object.entries(cfg.hooks)) {
    for (const g of groups) for (const h of g.hooks) if (h.type === 'command') out.push({ event, command: h.command });
  }
  return out;
}

describe.skipIf(process.platform === 'win32')('characterization: every hook runs harmlessly in an untrusted project', () => {
  const project = mkdtempSync(join(tmpdir(), 'kilamu-char-'));
  afterAll(() => rmSync(project, { recursive: true, force: true }));
  const seen = new Set<string>();
  const cases = hookCommands().filter((c) => !seen.has(`${c.event}|${c.command}`) && seen.add(`${c.event}|${c.command}`));

  it.each(cases.map((c) => [c.event, c.command.replace(/.*\//, '').replace(/"$/, ''), c] as const))('%s: %s exits 0', (event, _name, c) => {
    const payload = JSON.stringify({ hook_event_name: event, session_id: 'char-test', cwd: project, tool_name: 'Bash', tool_input: { command: 'echo hi' }, tool_response: { stdout: 'hi' } });
    const r = spawnSync('sh', ['-c', c.command], {
      input: payload,
      encoding: 'utf8',
      cwd: project,
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PROJECT_DIR: project, KILAMU_DATA_DIR: '' },
      timeout: 20_000,
    });
    expect(r.status, r.stderr).toBe(0);
    // Untrusted project (no `kilamu init`): every Kilamu hook is a silent no-op.
    expect(r.stdout.trim()).toBe('');
  });
});

describe('characterization: the frontmatter parser rejects bad fixtures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kilamu-fm-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it.each([
    ['no frontmatter', 'You are an agent.\n'],
    ['unterminated block', '---\nname: x\nYou are an agent.\n'],
    ['malformed line', '---\nname x\n---\nbody\n'],
  ])('%s throws', (_label, text) => {
    const f = join(dir, 'bad.md');
    writeFileSync(f, text);
    expect(() => parseFrontmatter(f)).toThrow();
  });
});
