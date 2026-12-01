# Kilamu Code: practices conformance report

Branch `feat/practices-conformance`, 2026-12-01.

## Conclusion

**30 of 30 practices are IMPLEMENTED. 0 are N/A. 0 are NOT ACHIEVED.** Each has an automated zero cost check (no model calls, no network) that passes. 10 of the 30 have a stated limit: the check proves the mechanism, but part of the practice depends on something the checks cannot reach. They are listed under Limitations.

These checks prove **conformance** to the practices. They do not show that Kilamu Code outperforms plain Claude Code: nothing in this work measures that. `FUTURE_EVAL.md` describes what would have to be measured.

## Evidence

- **Single entry point:** `scripts/check_all.sh` (`npm run check:all`) runs the typecheck, the whole vitest suite and `scripts/check_practices.py --check`. `python3 scripts/check_practices.py --final` also requires a final status for every practice and git tracked evidence.
- **Final full run** (`sh scripts/check_all.sh --final`, 2026-12-01, 7 min): typecheck clean; vitest 57 files, 875 passed, 2 skipped (both pre-existing and platform conditional), 0 failed; `practices status: IMPLEMENTED 30`; `check_all: OK`. `claude plugin validate .` (a local manifest check, no model call): Validation passed.
- **Baseline before any change:** 705 passed, 1 failed, 2 skipped. The failure (`tests/e2e/hud-statusline.test.ts`, "keeps the execution segment when telemetry.db is unusable") passed when rerun alone: a pre-existing timing flake under load.
- **Kilamu dogfooding:** the work ran as Kilamu execution `ex_0mx4m02rzdde9f68449` (SINGLE mode, 10 chained tasks). `kilamu verify` ran `npm run typecheck`, `npm test` and a `PRACTICES_STATUS.md` pattern check for every group, and every group reached VERIFIED. GE failed its first verification (the new hook was missing from the HUD's hook registry). It was fixed and verified on attempt 2.
- **Per practice evidence:** `PRACTICES_STATUS.md`, generated from the repository by `scripts/check_practices.py`, gives each practice's file and line and the test file holding its `P<n>:` check.
- **Checks were tried against bad input:** invalid handoff and run log fixtures, frontmatter without a header, a plan chain of 13, an agent granted `Agent`, a duplicate sentence in an agent prompt, and a missing report heading all fail. The guard has 70+ exact allow, ask and deny cases, including benign commands that must pass. Two real regex bugs in the guard were found this way and fixed before commit.

| Group | Practices | Main mechanism | Check file |
|---|---|---|---|
| A | 1 to 4 | role registry with `canDelegate`, triage factor in mode selection, `MAX_DELEGATION_DEPTH = 2` | `tests/practices/agents.test.ts`, `orchestration.test.ts` |
| B | 5 to 8 | conflict serialisation, `MAX_CHAIN_LENGTH = 12`, `kilamu merge` (merges writer branches, aborts and reports conflicts), concurrency queue | `parallel.test.ts` (real git worktrees) |
| C | 9 to 12 | `schemas/handoff.schema.json` validated before every dispatch, verbatim `goal`, context budget | `handoff.test.ts` plus fixtures |
| D | 13 to 17 | self attestation refused, VERIFIED only via a stored run, attestation never gates alone, reproduce first rule, checkpoint per attempt | `verification.test.ts` (real CLI) |
| E | 18 to 21 | one retry by default, `maxTurns`, wall clock cap, no diff progress block, PreToolUse guard | `failure.test.ts`, `guard.test.ts` (real hook process) |
| F | 22 to 25 | large debugging routes to opus, byte identical brief prefix, prompt lint, cost per task | `cost-prompts.test.ts` |
| G | 26 to 28 | guard deny rules, data not instructions rule everywhere, test weakening detection | `guard.test.ts`, `safety.test.ts` |
| H | 29, 30 | run log with JSON schema in `kilamu report --json`, fixture summariser, five section close | `observability.test.ts` plus fixtures |

## What was not verified

- No live Claude Code session was run (by design: zero cost). Hook payload handling is tested by feeding the hook process real JSON payloads, not by Claude Code itself.
- `MANUAL_SMOKE_TEST.md` was written but not run.

## Limitations (implemented, with a stated limit)

| # | Limit |
|---|---|
| 6 | Merging and conflict reporting are tested with real worktrees. Dispatching writers with the Agent tool's `isolation: "worktree"` needs a model session and is unverified. |
| 8 | Concurrency cap and queue are enforced. Backoff on rate limits is a skill rule only: Kilamu makes no API calls itself. |
| 18 | The brief says retry once; the engine allows `maxRetries` attempts (default now 1 retry). |
| 19 | `maxTurns` is enforced by Claude Code from agent frontmatter (not exercised live). The wall clock cap is flagged by `kilamu status`, not enforced by stopping the agent. |
| 20 | Loop detection covers calls the guard sees: `Read` only for secret looking paths. |
| 21 | The guard acts only in projects initialised with `kilamu init`, like every Kilamu hook. It adds about 0.3 to 0.5 s per guarded call on this machine (measured under load). |
| 23 | Proven as a byte identical brief prefix. Actual cache reuse by Claude Code is not measured. |
| 24 | Contradiction detection is a heuristic (the same phrase after "never" and "always"). A reworded contradiction appended to an agent was not caught. |
| 25 | Cost per task needs statusline samples (the HUD statusline); without them the report says UNAVAILABLE. The summariser is tested on fixture logs. |
| 29 | Tokens per agent are logged as null with a reason: Claude Code does not expose per subagent usage. Tokens and cost are logged per run when statusline samples exist. |

The guard's patterns are deliberately simple shell matching, not a shell parser. An obfuscated command (variables, `eval`, encoded strings) can get past it. It is defence in depth on top of Claude Code's permissions, not a sandbox.

## Changes that alter existing behaviour, and how to revert them

Every group is one commit (plus `6f854d9`, which adds a schema file the C commit missed). `git revert <commit>` undoes a group.

| Change | Commit | Revert or opt out |
|---|---|---|
| Plans whose dependency chain exceeds 12 tasks are rejected | `e813303` | raise `MAX_CHAIN_LENGTH` in `src/orchestrator/limits.ts`, or revert |
| New command `kilamu merge <branch>...` | `e813303` | revert |
| Brief text restructured: rules first, then goal, task, files, criteria, commands. `kilamu next --json` briefs gain a `handoff` object. Plans accept `goal` | `84f4739` + `6f854d9` | revert both |
| Attestation only tasks are rejected at plan time (was a warning). `tests/unit/orchestrator/graph.test.ts` and `tests/e2e/review-regressions.test.ts` were updated for this | `9e258bc` | revert |
| Default `execution.maxRetries` 2 to 1 (2 attempts instead of 3) | `e5cda1e` | `kilamu config set execution.maxRetries 2` per project, or revert |
| New PreToolUse guard (ask and deny decisions) in trusted projects | `e5cda1e` | `KILAMU_GUARD=off`, or remove the `PreToolUse` entry from `hooks/hooks.json` |
| A retry that submits byte identical owned files is blocked | `e5cda1e` | revert |
| Agents declare `maxTurns` (20 to 60) | `e5cda1e` | delete the line in `agents/*.md` |
| New config key `execution.maxTaskMinutes` (60) and a cap marker in `kilamu status` | `e5cda1e` | revert |
| Large debugging tasks route to opus | `4b01ac7` | set `models.debugging` to `fable` or `inherit`, or revert |
| `kilamu report` adds `Cost per task:` and `Tokens per task:` lines (`4b01ac7`), a `Not verified:` line and `runLog` in JSON (`533522b`) | `4b01ac7`, `533522b` | revert |
| Skill text: orchestrate (triage, goal, worktrees, rate limits, five sections), plus a data rule line in resume, setup and hud | groups A to H | revert the group |

Every existing agent, skill and hook still loads and behaves as before outside the changes listed above. The characterization checks in `tests/practices/characterization.test.ts` assert that every agent and skill parses with valid frontmatter and that every hook exits 0 silently in an untrusted project.

## Risks

- The guard can produce false positives (an `ask` on a legitimate `rm -r`, a deny on a fixture holding a real looking key outside test paths). `KILAMU_GUARD=off` is the escape hatch.
- Rejecting attestation only tasks and chains over 12 may refuse plans that worked before.
- The guard's latency applies to every Bash, Edit and Write call in trusted projects.

## Cost

The checks themselves cost nothing: no model calls, no network. The session that did the work used your subscription: `kilamu report` for the execution measured 220.9K tokens and $13.23 at list price (statusline `cost.total_cost_usd`, computed client side, not your bill on a subscription plan), $1.32 per task and per verified task over 10 tasks. These figures come from the new cost per task lines, so they are also live evidence that the lines work. Verification time only: one full suite run takes about 6 to 7 minutes on this machine, and `kilamu verify` ran it once per group (11 runs including the retry), plus the final `check_all` run.
