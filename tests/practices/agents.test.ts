import { describe, expect, it } from 'vitest';
import { ROLE_DEFINITIONS } from '../../src/agents/roles.ts';
import { MAX_DELEGATION_DEPTH } from '../../src/orchestrator/limits.ts';
import { agentFiles, toolsOf, type PromptFile } from './lib.ts';

/** Static validation of the agent definitions (practices 1, 3, 4). No model calls. */
const agents = agentFiles();
const roleOf = (a: PromptFile) => Object.values(ROLE_DEFINITIONS).find((r) => r.agentType === `kilamu-code:${a.frontmatter.name}`);
const SPAWN_TOOLS = ['Agent', 'Task'];
const WRITE_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
const COST_RANK: Record<string, number> = { haiku: 0, sonnet: 1, opus: 2, fable: 3 };

describe('P1: agent count is small and every agent has a distinct responsibility', () => {
  it('3 to 8 agents, unique names and descriptions, one registry role each', () => {
    expect(agents.length).toBeGreaterThanOrEqual(3);
    expect(agents.length).toBeLessThanOrEqual(8);
    expect(new Set(agents.map((a) => a.frontmatter.name)).size).toBe(agents.length);
    expect(new Set(agents.map((a) => a.frontmatter.description)).size).toBe(agents.length);
    for (const a of agents) expect(roleOf(a), a.path).toBeDefined();
    const roles = Object.values(ROLE_DEFINITIONS).filter((r) => r.agentType);
    expect(roles.length).toBe(agents.length);
  });
});

describe('P3: specialists never spawn agents; delegation depth is capped at 2', () => {
  it('only the lead may delegate, and no agent definition grants a spawn tool', () => {
    const delegators = Object.values(ROLE_DEFINITIONS).filter((r) => r.canDelegate);
    expect(delegators.map((r) => r.role)).toEqual(['lead']);
    expect(delegators[0]!.agentType).toBeNull();
    for (const a of agents) {
      for (const t of SPAWN_TOOLS) expect(toolsOf(a), `${a.path} grants ${t}`).not.toContain(t);
      expect(roleOf(a)!.canDelegate).toBe(false);
    }
  });

  it('the deepest possible chain is lead → specialist = depth 2', () => {
    // Depth of a role = 1 + the deepest role it can dispatch. Specialists dispatch nothing.
    const depth = (canDelegate: boolean): number => (canDelegate ? 1 + Math.max(...agents.map((a) => depth(roleOf(a)!.canDelegate))) : 1);
    expect(depth(true)).toBe(MAX_DELEGATION_DEPTH);
  });

  it('a bad fixture granting Agent to a specialist is caught', () => {
    const bad: PromptFile = { path: 'fixture.md', body: '', frontmatter: { name: 'developer', tools: 'Read, Agent' } };
    expect(SPAWN_TOOLS.some((t) => toolsOf(bad).includes(t))).toBe(true);
  });
});

describe('P4: precise WHEN description, least privilege tools, cheapest adequate model', () => {
  it.each(agents.map((a) => [a.frontmatter.name!, a] as const))('%s', (_n, a) => {
    const role = roleOf(a)!;
    expect(a.frontmatter.description).toMatch(/\bUse (for|to|when)\b/);
    // Model in the file matches the registry default (the routing the engine passes per Agent call).
    expect(a.frontmatter.model).toBe(role.defaultModel);
    const tools = toolsOf(a);
    if (!role.writes) for (const t of WRITE_TOOLS) expect(tools, `${a.path} is read-only but grants ${t}`).not.toContain(t);
    // Reviewers are read-only.
    if (/review|verif/.test(a.frontmatter.name!)) expect(role.writes).toBe(false);
    // No web tools: nothing in the agents' job needs network access.
    expect(tools.filter((t) => t.startsWith('Web'))).toEqual([]);
  });

  it('the strongest model is reserved for design and security; fact finding uses the cheapest', () => {
    const byModel = (m: string) => agents.filter((a) => a.frontmatter.model === m).map((a) => a.frontmatter.name).sort();
    expect(byModel('opus')).toEqual(['architect', 'security-reviewer']);
    expect(ROLE_DEFINITIONS.researcher.defaultModel).toBe('haiku');
    for (const a of agents) expect(COST_RANK[a.frontmatter.model!]).toBeLessThanOrEqual(COST_RANK.opus!);
  });
});
