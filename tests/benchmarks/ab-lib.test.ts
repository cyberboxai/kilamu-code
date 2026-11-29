import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSafeRef, checkArmPlugins, classifyResult, completePairs, copyFiles, TOOL_PROFILES, engaged, hashTree, listGitVisible, parseStream, prng, shuffle, totalTokens, trialEnv } from '../../scripts/ab-lib.ts';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'kilamu-ab-lib-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const write = (root: string, rel: string, body = rel): void => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), body);
};

const lines = (...events: unknown[]): string => events.map((e) => JSON.stringify(e)).join('\n');
const toolUse = (name: string, input: Record<string, unknown>, parent: string | null = null) => ({
  type: 'assistant',
  parent_tool_use_id: parent,
  message: { content: [{ type: 'tool_use', name, input }] },
});

describe('parseStream', () => {
  it('extracts the result event, loaded plugins and MCP server count', () => {
    const s = parseStream(lines(
      { type: 'system', subtype: 'init', plugins: [{ name: 'kilamu-code', path: '/x' }, 'other'], mcp_servers: [{ name: 'a' }, { name: 'b' }] },
      { type: 'result', total_cost_usd: 0.12, num_turns: 3 },
    ));
    expect(s.result).toEqual({ type: 'result', total_cost_usd: 0.12, num_turns: 3 });
    expect(s.plugins).toEqual(['kilamu-code', 'other']);
    expect(s.mcpServers).toBe(2);
    expect(s.badLines).toBe(0);
  });

  it('reports null (not zero) when the init event lacks plugin or MCP fields', () => {
    const s = parseStream(lines({ type: 'system', subtype: 'init' }));
    expect(s.plugins).toBeNull();
    expect(s.mcpServers).toBeNull();
    expect(s.result).toBeNull();
  });

  it('counts kilamu CLI calls only when kilamu is the command being run', () => {
    const s = parseStream(lines(
      toolUse('Bash', { command: 'kilamu status --json' }),
      toolUse('Bash', { command: 'npm test 2>&1 | kilamu compress --source "npm test"' }),
      toolUse('Bash', { command: 'cd /p && kilamu verify T1' }),
      toolUse('Bash', { command: 'echo $(kilamu version)' }),
      toolUse('Bash', { command: 'echo kilamu' }),
      toolUse('Bash', { command: 'ls .kilamu/state' }),
      toolUse('Bash', { command: 'cat kilamu-code/README.md' }),
      toolUse('Bash', { command: 'npm test\nkilamu verify T2' }),
      toolUse('Bash', { command: '"$CLAUDE_PLUGIN_ROOT/bin/kilamu" status' }),
      toolUse('Bash', { command: '/opt/k/bin/kilamu next --json' }),
      toolUse('Bash', { command: 'echo done # see kilamu docs' }),
    ));
    expect(s.engagement.kilamuCliCalls).toBe(7);
  });

  it('counts Kilamu skills and main-agent subagent calls, ignoring nested subagent traffic', () => {
    const s = parseStream(lines(
      toolUse('Skill', { skill: 'kilamu-code:orchestrate' }),
      toolUse('Skill', { skill: 'other-plugin:thing' }),
      toolUse('Agent', { subagent_type: 'kilamu-code:developer', prompt: 'x' }),
      toolUse('Task', { subagent_type: 'general-purpose', prompt: 'y' }),
      toolUse('Agent', { prompt: 'nested' }, 'toolu_parent'),
      toolUse('Bash', { command: 'kilamu status' }, 'toolu_parent'),
    ));
    expect(s.engagement).toEqual({ subagentCalls: 2, kilamuAgentCalls: 1, kilamuCliCalls: 0, kilamuSkills: ['kilamu-code:orchestrate'] });
  });

  it('counts unparseable lines instead of throwing', () => {
    const s = parseStream(`not json\n\n${JSON.stringify({ type: 'result' })}\n{"broken"`);
    expect(s.badLines).toBe(2);
    expect(s.result).toEqual({ type: 'result' });
  });
});

describe('hashTree', () => {
  it('is stable and detects edits, additions, deletions and renames in nested directories', () => {
    const d = tmp();
    write(d, 'a.test.js', 'one');
    write(d, 'data/x.json', '{}');
    const base = hashTree(d);
    expect(hashTree(d)).toBe(base);

    write(d, 'data/x.json', '{"a":1}');
    const edited = hashTree(d);
    expect(edited).not.toBe(base);

    write(d, 'data/y.json', '{}');
    expect(hashTree(d)).not.toBe(edited);
    rmSync(join(d, 'data', 'y.json'));
    expect(hashTree(d)).toBe(edited);

    const e = tmp();
    write(e, 'a.test.js', 'one');
    write(e, 'data/z.json', '{"a":1}');
    expect(hashTree(e)).not.toBe(edited);
  });
});

describe('prng and shuffle', () => {
  it('reproduces the same sequence from the same seed', () => {
    const a = prng(42);
    const b = prng(42);
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(prng(43)()).not.toBe(xs[0]);
  });

  it('returns a permutation without mutating the input, and both orders occur for two arms', () => {
    const input = ['A', 'B'] as const;
    const rand = prng(7);
    const orders = new Set(Array.from({ length: 50 }, () => shuffle(input, rand).join('')));
    expect(orders).toEqual(new Set(['AB', 'BA']));
    expect(input).toEqual(['A', 'B']);
    expect(shuffle([1, 2, 3, 4, 5], prng(1)).sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('listGitVisible and copyFiles', () => {
  it('lists tracked and untracked-but-not-ignored files only, and copies them', () => {
    const repo = tmp();
    const git = (...a: string[]) => {
      const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
    };
    git('init', '-q');
    write(repo, '.gitignore', '.omc/\nnode_modules/\n');
    write(repo, 'fx/task/TASK.md');
    write(repo, 'fx/task/src/a.js');
    git('add', '-A');
    git('commit', '-qm', 'init');
    write(repo, 'fx/task/test/new.test.js');
    write(repo, 'fx/task/.omc/state/x.json');
    write(repo, 'fx/task/node_modules/m/index.js');
    write(repo, 'fx/other/TASK.md');

    const files = listGitVisible(repo, join(repo, 'fx', 'task'));
    expect(files).toEqual(['TASK.md', 'src/a.js', 'test/new.test.js']);

    const dest = tmp();
    copyFiles(join(repo, 'fx', 'task'), files, dest);
    expect(hashTree(dest)).toBe(hashTree((() => {
      const ref = tmp();
      write(ref, 'TASK.md', 'fx/task/TASK.md');
      write(ref, 'src/a.js', 'fx/task/src/a.js');
      write(ref, 'test/new.test.js', 'fx/task/test/new.test.js');
      return ref;
    })()));
  });

  it('refuses fixtures outside the repository and empty fixtures', () => {
    const repo = tmp();
    spawnSync('git', ['init', '-q'], { cwd: repo });
    expect(() => listGitVisible(repo, tmp())).toThrow(/outside the repository/);
    mkdirSync(join(repo, 'empty'));
    expect(() => listGitVisible(repo, join(repo, 'empty'))).toThrow(/no tracked files/);
  });
});

describe('engaged', () => {
  const none = { subagentCalls: 3, kilamuAgentCalls: 0, kilamuCliCalls: 0, kilamuSkills: [] };
  it('is false for generic subagents only, true for any Kilamu CLI call, skill or agent', () => {
    expect(engaged(none)).toBe(false);
    expect(engaged({ ...none, kilamuCliCalls: 1 })).toBe(true);
    expect(engaged({ ...none, kilamuSkills: ['kilamu-code:review'] })).toBe(true);
    expect(engaged({ ...none, kilamuAgentCalls: 1 })).toBe(true);
  });
});

describe('totalTokens', () => {
  it('prefers modelUsage summed across models (subagent and background traffic included)', () => {
    expect(totalTokens({
      usage: { input_tokens: 1, output_tokens: 1 },
      modelUsage: {
        'claude-sonnet': { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40 },
        'claude-haiku': { inputTokens: 5, outputTokens: 5 },
      },
    })).toEqual({ tokens: 380, source: 'modelUsage' });
  });
  it('falls back to usage, then to null', () => {
    expect(totalTokens({ usage: { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 5, cache_creation_input_tokens: 7 }, modelUsage: {} }))
      .toEqual({ tokens: 17, source: 'usage' });
    expect(totalTokens({ type: 'result' })).toEqual({ tokens: null, source: null });
    expect(totalTokens(null)).toEqual({ tokens: null, source: null });
  });
});

describe('checkArmPlugins', () => {
  it('accepts arm B = arm A plus Kilamu', () => {
    expect(checkArmPlugins([], ['kilamu-code'])).toEqual({ error: null, builtinDiff: [] });
    expect(checkArmPlugins(['agents-md'], ['agents-md', 'kilamu-code@inline']).error).toBeNull();
  });
  it('tolerates but reports Claude Code built-ins present in one arm only', () => {
    // Observed in a live probe: cc-plugin-easel registered in arm A only.
    expect(checkArmPlugins(['cc-plugin-privacy', 'cc-plugin-easel'], ['kilamu-code', 'cc-plugin-privacy']))
      .toEqual({ error: null, builtinDiff: ['cc-plugin-easel'] });
    expect(checkArmPlugins([], ['kilamu-code', 'cc-plugin-x']).builtinDiff).toEqual(['cc-plugin-x']);
  });
  it('rejects unknown plugin lists, Kilamu in arm A, and any other difference', () => {
    expect(checkArmPlugins(null, ['kilamu-code']).error).toMatch(/cannot be checked/);
    expect(checkArmPlugins(['kilamu-code'], ['kilamu-code']).error).toMatch(/arm A loaded Kilamu/);
    expect(checkArmPlugins(['omc'], ['kilamu-code']).error).toMatch(/missing plugins.*omc/);
    expect(checkArmPlugins([], ['kilamu-code', 'omc']).error).toMatch(/exactly Kilamu/);
    expect(checkArmPlugins(['cc-plugin-easel'], ['cc-plugin-easel']).error).toMatch(/adds: nothing/);
  });
});

describe('trialEnv', () => {
  it('drops the parent session identity, flags and KILAMU_* but keeps auth/config and ordinary variables', () => {
    const env = trialEnv({
      HOME: '/h', LANG: 'C', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_MESSAGING_TOKEN: 't',
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1', CLAUDE_PLUGIN_ROOT: '/r', KILAMU_SESSION_ID: 'k', KILAMU_DATA_DIR: '/d',
      CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_OAUTH_TOKEN: 'o', ANTHROPIC_API_KEY: 'a',
    }, '/repo');
    expect(env).toEqual({ HOME: '/h', LANG: 'C', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_OAUTH_TOKEN: 'o', ANTHROPIC_API_KEY: 'a' });
  });
  it('removes PATH entries inside the repository only', () => {
    expect(trialEnv({ PATH: '/usr/bin:/repo/bin:/repo:/repo-other/bin::/bin' }, '/repo').PATH).toBe('/usr/bin:/repo-other/bin:/bin');
  });
});

describe('classifyResult', () => {
  it('scores successes and max-turns as task outcomes, everything else as infrastructure errors', () => {
    expect(classifyResult({ type: 'result', subtype: 'success', is_error: false })).toBe('ok');
    expect(classifyResult({ type: 'result', subtype: 'error_max_turns', is_error: true })).toBe('task-error');
    // Observed live: usage-limited sessions end with is_error true, cost 0, 1-2 turns.
    expect(classifyResult({ type: 'result', subtype: 'success', is_error: true, result: 'usage limit reached' })).toBe('infra-error');
    expect(classifyResult({ type: 'result', subtype: 'error_during_execution', is_error: true })).toBe('infra-error');
    expect(classifyResult(null)).toBe('infra-error');
  });
});

describe('completePairs', () => {
  const t = (task: string, run: number, arm: string, isError = false, infraError?: boolean) => ({ task, run, arm, isError, infraError });
  it('keeps only pairs with one error-free trial per arm', () => {
    const done = completePairs([
      t('a', 1, 'A-plain'), t('a', 1, 'B-kilamu'),
      t('b', 1, 'A-plain'), t('b', 1, 'B-kilamu', true),
      t('c', 1, 'A-plain'),
      t('d', 1, 'A-plain'), t('d', 1, 'A-plain'),
      t('e', 2, 'B-kilamu'), t('e', 2, 'A-plain', false, true),
      t('a', 2, 'B-kilamu'), t('a', 2, 'A-plain'),
    ]);
    expect([...done].sort()).toEqual(['a#1', 'a#2']);
  });
});

describe('completePairs with more than two arms', () => {
  const t = (task: string, run: number, arm: string) => ({ task, run, arm, isError: false });
  it('keeps a group only when every requested arm is present exactly once', () => {
    const arms = ['A-plain', 'B-kilamu', 'C-explicit'];
    const done = completePairs([
      t('a', 1, 'A-plain'), t('a', 1, 'B-kilamu'), t('a', 1, 'C-explicit'),
      t('b', 1, 'A-plain'), t('b', 1, 'B-kilamu'),
    ], arms);
    expect([...done]).toEqual(['a#1']);
    // A two-arm resume of the same data treats the three-trial group as not exact.
    expect([...completePairs([t('a', 1, 'A-plain'), t('a', 1, 'B-kilamu'), t('a', 1, 'C-explicit')])]).toEqual([]);
  });
});

describe('TOOL_PROFILES', () => {
  it('keeps narrow identical to the allow-list of runs up to 2026-11-29 and widens only by adding', () => {
    expect(TOOL_PROFILES.narrow).toEqual(['node', 'npm', 'git', 'ls', 'cat']);
    for (const c of TOOL_PROFILES.narrow) expect(TOOL_PROFILES.wide).toContain(c);
    // The commands agents were denied in the 70-trial run.
    for (const c of ['sed', 'python3', 'cd']) expect(TOOL_PROFILES.wide).toContain(c);
  });
});

describe('assertSafeRef', () => {
  it('accepts branch names, remote refs and commit-ish suffixes', () => {
    for (const r of ['main', 'origin/feat/session-engagement-hint', 'v0.1.0', 'cf5f784', 'HEAD~2', 'main^{commit}']) expect(assertSafeRef(r)).toBe(r);
  });
  it('refuses option-like, empty or shell-looking refs', () => {
    for (const r of ['--output=/tmp/x', '-n', '', 'a b', 'x;rm', '$(id)', 'a\nb']) expect(() => assertSafeRef(r)).toThrow(/unsafe or invalid git ref/);
  });
});
