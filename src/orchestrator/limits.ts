/**
 * Structural limits on orchestration (practices 3 and 7). Kept in one place so the rules, the plan
 * validator and the zero cost checks agree.
 *
 * Delegation depth: the lead (main session, depth 1) may dispatch specialists (depth 2). Specialists
 * cannot dispatch anyone: no agent definition grants the Agent or Task tool (checked by
 * tests/practices/agents.test.ts), so depth can never exceed 2.
 */
export const MAX_DELEGATION_DEPTH = 2;

/**
 * Longest dependency chain (tasks on the critical path, counted in tasks) a plan may declare.
 * Long serial chains accumulate drift and leave nothing to parallelise: scale in breadth instead.
 */
export const MAX_CHAIN_LENGTH = 12;
