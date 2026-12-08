# Kilamu Code: Progress Report (0.1.0)

## Self-improvement programme (in progress, branch `self-improve/programme`, worktree `.worktrees/self-improve`)

Resume from this section alone. Mission: improve Kilamu with evidence, inside the founder's Safety Rails (no merge into main, no spend without approval, nothing outside the repository, protections may only get stronger). Rollback tag: `kilamu-before-self-improvement` (main 0115795).

- Files: `SELF_ASSESSMENT.md`, `OBJECTIVES.md`, `LINEAGE.md`, `SELF_IMPROVEMENT_LOG.md`, `DECISIONS.md`, evaluator in `eval/` (README there).
- Done: Phase 1 (self-assessment) and Phase 2 (objectives, evaluator eval-v1, deterministic baseline of the incumbent).
- Done: cycle 1 (zero cost), see `SELF_IMPROVEMENT_LOG.md`. Candidates C1, C2 and C3 are on branches `self-improve/c1-guard-default-on`, `self-improve/c2-guard-coverage` and `self-improve/c3-guard-fast-start` (worktrees `.worktrees/c1`, `c2`, `c3`). C3 is the provisional incumbent: held-out safety 21/42 vs 12/42 (0/42 in a fresh install), guard latency about 55% lower after init, but about 0.2 to 0.45 s per call more in projects without `kilamu init` (D-004).
- Done: cycle 2 (zero cost). C4 (`self-improve/c4-guard-lazy-trust`, worktree `.worktrees/c4`) cuts fresh-install guard time from about 256 to 213 ms per call with identical decisions. Not promoted: below threshold and outside eval-v1. C3's merge summary is on its branch (`MERGE_SUMMARY.md`).
- Done: cycle 3 (zero cost to build). C5 (`self-improve/c5-thin-surface`, head 896e3d6, worktree `.worktrees/c5`), the bold idea: every skill becomes user-invoked only and the SessionStart hint is off by default. Full check green (vitest 997 passed, 0 failed; practices 30/30; validate passes); safety decisions identical to C3. Waits for the model-backed cycle. eval-v1 cannot credit C5: `claude plugin details` still counts user-invoked skills (it reports 1,274 tokens). Claude Code's own skill listing leaves them out (inferred from reading the 2.1.337 code, not measured), so the real saving is about 850 plus 120 tokens per session. C5's real test is O1 and O3, which need paid runs.
- Done: cycle 4. Founder decisions recorded (D-008). C6 narrows the state rule. eval-v2 frozen (D-009). `develop` (worktree `.worktrees/develop`) integrates everything (D1), with a PR to `main` for the founder. Safety on the independent held-out v2 corpus: 23/40 vs G0 9/40 initialised and 0/40 fresh. Always-on measured: +606 tokens vs G0 +1,357. C5's saving is measured (751 tokens), replacing the inference above.
- Done: model-backed dev run (223 trials, 6.89 USD; about 8.1 of the 10 USD approval used). No arm beats plain Claude Code with a CI excluding 0. C3 vs G0: no change. C5 vs G0: task success −3.5 points [−10.5, 0.0], missing the −10 margin by 0.5 (D-010). Held-out model run not done: the remaining budget could not settle it.
- Stopped: spend stop condition reached.
- Done: the founder merged PR #26 into `main` with C5 as is (D-011, merge commit fe7bb91).
- Next: nothing in scope until a new spend approval. Open items: C5's task-success question, hb19's reason, secret-literal-in-source corpus cases, the duplicate loop locks and hook profiles.
- Blocked: further model runs need a new spend approval.
- Do not touch: `feat/context-feedback-capabilities` and its uncommitted files in the main checkout (another execution).

## OMC and ECC principles (complete, branch `feat/omc-ecc-principles`)

Resume from this section alone. Mission: adopt principles from oh-my-claudecode and ecc (MIT) into Kilamu by
re-implementation, zero cost (no model calls; network only in Phase 0), every new hook, scanner and gate off
until enabled in `.kilamu/config.json`, one commit per principle with its tests, Python 3.11 stdlib.
Worktree: `.worktrees/omc-ecc`, based on `f46b095` (the capability flags and shared Python helper of
`feat/context-feedback-capabilities`, which this work extends). Docs: `docs/adoption/` (REFERENCES,
PRACTICES_STATUS for the 14 principles, ADOPTION, FINAL_REPORT) and root `THIRD_PARTY_NOTICES.md`.

- Phase 0 done: OMC `a1ae209c` and ECC `4adeee67` cloned to `/tmp/kilamu-refs/`, both MIT; README counts checked (`docs/adoption/REFERENCES.md`); status audit (`docs/adoption/PRACTICES_STATUS.md`).
- Phase 1 done: `docs/adoption/ADOPTION.md`, 8 build items.
- Baseline (clean worktree `.worktrees/omc-ecc-base` at `f46b095`): typecheck clean; vitest 929 passed, 1 failed (P20 real CLI test, 30 s timeout under load, passes alone 7/7), 2 skipped; Python 50 OK; `check_practices --check` already stale at the base (SKILL.md line shift).
- Item 1 (with 2) done: `scripts/evidence_gate.py`, `bin/kilamu-evidence`, 11 tests, mutation check 8/8 caught.
- Item 7 done: `scripts/review_bundle.py`, `bin/kilamu-review`, 14 tests; mutation check first left 1 of 10 alive (a missing criterion was only caught through the APPROVE rule), test strengthened, now 10/10.
- Item 8 done: `hooks/profile.sh`, `hookProfileAllows` in `src/cli/hook-gate.ts`, guard rule `hook-profile-change` (ask), 5 tests, 8/8 mutations caught, hook and guard vitest suites 157 passed.
- Item 9 and 14 done: `scripts/install_manifest.py`, `bin/kilamu-own`, 14 tests, 10/10 mutations caught.
- Item 10 done: `scripts/config_scan.py`, `bin/kilamu-scan`, 11 tests, 14/14 mutations caught (the outside path test first failed for the wrong reason, fixed). Kilamu's own agents, skills and hooks: 0 findings.
- Item 3 done: `scripts/preflight.py`, `hooks/preflight.sh` (registered for Bash, no-op unless trusted, in profile and `features.preflight`), `bin/kilamu-preflight`, 14 tests, 12/12 mutations caught. Benign twins caught two false positives in my own rules (SQL words in a grep, `.env.example`), fixed in the rules.
- Item 11 (with 5) done: `scripts/session_save.py`, `bin/kilamu-session`, SECURITY.md warning, 9 tests, 10/10 mutations caught.
- Item 4 done: `scripts/loop_lock.py`, `bin/kilamu-lock`, 14 tests incl. 8 process races, 11/11 mutations caught. Race mutations were first caught only by chance; two deterministic tests fixed that. Not wired into the orchestrate skill (that would change prompts for everyone).
- Phase 3 done: 83/83 mutations caught (8 survivors at first, each fixed); flags off: 26/26 hook runs identical to the base, the new hook silent; final `check_all` with Python networking blocked: typecheck clean, vitest 933 passed 2 skipped, Python 147 OK, practices 30 IMPLEMENTED.
- Phase 4 done: `docs/adoption/FINAL_REPORT.md`, CHANGELOG entry.
- Next: nothing in scope. For the founder: review the branch; decide whether to wire the loop lock, evidence ledger and manifest into the skill and engine; item 13 later. Expect merge conflicts with the uncommitted main checkout work in hooks.json and session telemetry.
- Leftovers: detached worktree `.worktrees/omc-ecc-base` (baseline only; remove with `git worktree remove --force .worktrees/omc-ecc-base`, it holds only untracked __pycache__), clones in `/tmp/kilamu-refs/`.
- Blocked: nothing.

## Context and feedback capabilities (in progress, branch `feat/context-feedback-capabilities`)

Resume from this section alone. Mission: four capabilities (repo map, post edit checks hook, triage plus plan validator, compact output runner), each switchable through `features.<flag>` in `.kilamu/config.json`, each proven by zero cost tests (stdlib `unittest` in `tests/python/`, `npm run test:py`, also run by `scripts/check_all.sh`). No subagents, Python 3.11+ stdlib only, one commit per capability.

- Kilamu execution: `ex_0mx52bxizf0eaa21c95` (SINGLE). Tasks: T0 foundation, T1 repo map, T2 compact output, T3 post edit hook, T4 triage, T5 integration and reports. `kilamu status` shows where it stands.
- Baseline (2026-12-01, `sh scripts/check_all.sh` on the new branch before behaviour changes): typecheck clean; vitest 59 files, 927 passed, 2 skipped, 0 failed; practices check consistent with HEAD (it later flagged a shifted line number caused by the T0 config edit, fixed by regenerating `PRACTICES_STATUS.md`).
- Decisions: flags live in a new `features` section of the TS config schema (the engine rejects unknown keys). Hook notes are in `docs/HOOKS_NOTES.md`, not `.kilamu/docs/` (git ignored). The plugin has no CLAUDE.md, so the short rules go into `agents/developer.md`, `agents/researcher.md` and `skills/orchestrate/SKILL.md`, and the scripts are reachable as bare commands through `bin/` shims. The post edit hook uses the same trust rule as the other Kilamu hooks.
- Done: T0 VERIFIED (commit "feat(config): add capability flags and shared Python helper"). T1 VERIFIED (commit "feat(repomap): ..."). T2 VERIFIED (commit "feat(compact): ..."), wiring by rule, reason in docs/HOOKS_NOTES.md.
- Next: T3 post edit checks hook.
- Blocked: nothing.

## OMC and ECC adoption, wave 1 (branch `feat/omc-ecc-adoption`, worktree `.worktrees/adopt`)

Resume from this section alone. Start point: tag `kilamu-before-adoption` (= main `0115795`). Sources:
`REFERENCES.md`. Plan and per-item state: `ADOPTION.md`. Notices: `THIRD_PARTY_NOTICES.md`.
Report: `docs/adoption/WAVE1_FINAL_REPORT.md`. Rules: zero cost, no network after Phase 0, every new hook off
until the project config enables it, never touch `src/safety/guard*.ts` or `hooks/guard.sh`.

- Done: Phase 0 (references, counts, licence scan, Kilamu status in `docs/adoption/WAVE1_PRACTICES_STATUS.md`), Phase 1 (`ADOPTION.md`).
- Done: A1 hook profiles (9 tests, 4 of 4 mutations killed; full suite 937 passed, 2 skipped).
- Done: A2 config protection (7 tests including the real hook process; 5 of 5 valid mutations killed after two test fixes: a fail-closed EACCES case and a case variant only the lowercase lookup covers).
- Done: A3 git hook bypass check (35 tests; 10 of 10 mutations killed, after adding two cases that pin `-C` skipping and `--unset-all`).
- Done: A4 loop lock and `kilamu loop` (12 tests, including 8 processes racing for 40 locks from a shared start barrier; 9 of 10 mutations killed. Survivor: removing the verify-after-write step, which only matters when a stale-lock break races a fresh create; no deterministic test reaches it without fault injection, so it is kept as defence in depth from OMC and reported).
- Done: A5 notice audit (6 tests; 5 of 5 mutations killed), added to `scripts/check_all.sh`.
- Done: Phase 3 (flags off: 0 per-case safety differences against main `0115795`, always-on tokens unchanged, new hook 8.6 ms median when off and 437.5 ms when on; `check_all.sh` under a no-network preload: 997 passed, 2 skipped, 0 network attempts; secret scan 0 hits) and Phase 4 (`docs/adoption/WAVE1_FINAL_REPORT.md`).
- Next: nothing in scope. For the founder: review the branch; decide whether to merge (never merged by the agent); the Later list in `ADOPTION.md` (OMC lookout parsers need approval because they touch `src/safety/guard.ts`).
- Blocked: nothing.
- Baseline (2026-12-07, main `0115795`): `tsc` clean; `check_practices.py --check` IMPLEMENTED 30; `claude plugin validate .` passes with 1 warning; vitest 926 passed, 2 failed, 2 skipped (59 files). Failure 1, `tests/practices/failure.test.ts` P20 "a retry that submits byte identical owned files", timed out at 32.5 s against a 30 s limit under load: the pre-existing load flake noted below. Failure 2, `KILAMU_HOOK_IDS matches the handlers in hooks/hooks.json`, was caused by this work's `hooks/hooks.json` edit landing while the baseline ran; A1 fixes it by registering the new hook id.
- Note: the live Kilamu guard in the authoring session denies shell commands whose text mentions the Kilamu data dir (kilamu-state-tamper false positive, already recorded by the self-improvement programme); file edits were made with the editor instead. Not loosened.

## Practices conformance work (complete, branch `feat/practices-conformance`)

Resume from this section alone. Task: apply the 30 practices, each with a zero cost check (no model calls, no network). Single entry point: `scripts/check_all.sh`. Status table: `PRACTICES_STATUS.md` (regenerated by `python3 scripts/check_practices.py --write`).

- Kilamu execution tracking this work: `ex_0mx4m02rzdde9f68449` (SINGLE mode, tasks P1, GA..GH, R chained). `kilamu status` shows where it stands.
- Done: Phase 0 audit (commit d1d137d holds the audit table with planned changes). Phase 1: `tests/practices/` (characterization + practice checks, tagged `P<n>:`), `scripts/check_all.sh` (`npm run check:all`), `scripts/check_practices.py`.
- Done and VERIFIED by `kilamu verify`: P1, GA to GH (all 30 practices). Result: 30 IMPLEMENTED, 0 N/A, 0 NOT ACHIEVED; see FINAL_REPORT.md.
- Phase 3 and 4 done: FINAL_REPORT.md, MANUAL_SMOKE_TEST.md (not run), FUTURE_EVAL.md. Final `check_all --final`: 875 passed, 2 skipped, 0 failed.
- Next: nothing in scope. Optional for the user: run MANUAL_SMOKE_TEST.md, review and merge the branch.
- Note: commit 6f854d9 adds schemas/handoff.schema.json that the GC commit 84f4739 missed.
- Blocked: nothing.
- Baseline (2026-12-01, before any behaviour change, `npm run check`): typecheck clean; vitest 705 passed, 1 failed, 2 skipped (46 files, about 10 min under load). The failure, `tests/e2e/hud-statusline.test.ts` "keeps the execution segment when telemetry.db is unusable", passes when rerun alone: a pre-existing timing flake under load, not caused by this work.

Last updated: 2026-11-26 · Lead: Claude (founding engineering team) · Founder: Wilker Flores

## Verification evidence (fresh runs)
| Check | Result |
|---|---|
| `npm run typecheck` (tsc strict, erasableSyntaxOnly) | clean, 0 errors |
| `npm test` (vitest: unit, integration, e2e) | **526 passed, 1 skipped** in 34 files on Linux (2026-11-29). The skipped test is Windows-only (`it.runIf(win32)`); no `.skip`/`.only` |
| `claude plugin validate .` | ✔ Validation passed |
| GitHub Actions CI (`.github/workflows/ci.yml`) | typecheck + tests green on Linux and macOS × Node 22 and 24, and Windows × Node 22 (A/B harness tests excluded there). Plugin validates with an unauthenticated, pinned CLI |
| `claude --plugin-dir . plugin list` / `plugin details` | ✔ loaded. 6 skills, 6 agents, 5 hooks; ~1,085 always-on tokens (Claude Code's estimate) |
| Live headless session (`claude -p --model haiku --plugin-dir .`) | SessionStart injected `[Kilamu Code] Active execution …`; `kilamu version` ran as a bare command through the plugin's `bin/` |
| Local benchmarks (`npm run bench`) | see `docs/COST_ENGINE.md` |
| A/B benchmark vs plain Claude Code (`scripts/ab-bench.ts`, sonnet, 3 tasks × 3 runs) | 18/18 trials verified (9/9 per arm). Kilamu costs +2.5% to +3.7% more on small tasks (always-on overhead). No subagents were spawned in either arm. No savings claimed. See `docs/COST_ENGINE.md` |
| A/B benchmark v2 (`--runs 5 --isolate`, 7 tasks, 70 trials, sonnet) | 35/35 verified in both arms. Kilamu costs **+6.9%** in total (+2.0% to +19.7% median per task) and was the more expensive arm in 31/35 pairs. Kilamu engaged in **0/35** sessions. See `docs/COST_ENGINE.md` |
| Live headless checks (2026-11-29, about 0.53 USD) | Orchestrate end-to-end: 4/4 tasks VERIFIED, execution COMPLETED; first run worked before planning, second run (plan-first skill) followed SUBAGENT mode with 4 subagents. PostToolUse compression: applied after the output-shape fix. SessionEnd: recorded in 3 of 4 sessions |
| Dogfood execution on this repo | `ex_0mwwme603e99d9f7829`: SINGLE mode, task B1 VERIFIED on 4/4 criteria (`npm run typecheck`, 2× file_contains, the benchmark run); evidence artifacts recorded |

## Feature classification

### IMPLEMENTED AND VERIFIED
These have automated tests, and where noted, live or dogfood evidence.
- **Plugin.** Manifest, single-plugin marketplace, 6 agents, 6 skills, 5 hooks. It validates and loads, and its orientation hook was verified live.
- **`kilamu` CLI.** Runs through Node type stripping with zero runtime dependencies. On the Bash PATH (verified live).
- **Plan intake.** Normalisation, validation (cycles, dependencies, criteria, read-only roles owning files, paths, numeric ranges), file-conflict serialisation, and policy rejection of unsafe verification commands at plan time.
- **Mode selection.** Deterministic SINGLE/SUBAGENT/TEAM with factors, reasons and constraints. TEAM falls back to SUBAGENT when teams are unavailable.
- **Task state machine.**
  - Guarded, atomic transitions.
  - VERIFIED only through a persisted, attempt-bound verification run.
  - Bounded retries; human unblock capped at two.
  - Blocking propagates through dependency chains to a fixpoint.
  - An execution becomes COMPLETED, CANCELLED, or reports PARTIAL.
- **Verification engine.** Argv-template command policy, no shell, process-group timeouts, file and artifact checks, attestations with a self-attestation guard, and evidence artifacts.
- **Durable state.** SQLite through `node:sqlite`; migrations v1 → v2; WAL; corruption quarantine; export, import, cleanup.
- **Recovery.** Session-scoped reconciliation, verify-first for changed or unprovable work, `recover --force`, and the SessionStart orientation (verified live).
- **Compaction.** PreCompact preservation instructions (output tested; live compaction not exercised).
- **Knowledge.** Incremental index, heuristic extractors for 10 language families, FTS5 search (ranking fixed after dogfooding), and cross-layer impact (customer_id fixture traced across 6 layers).
- **Context.** Budgeted, fenced, redacted context packs. Content-addressed artifacts with line-range retrieval. Log compression (e2e: a failure in the middle of a 4,000-line log found with its range).
- **Memory.** Validation with resolvable evidence, staleness detection, promotion rules, Markdown and JSON export, and secret rejection.
- **Cost.** Statusline usage samples labelled MEASURED, budget estimates labelled ESTIMATED, budget stop, cost per verified task with UNAVAILABLE when unknown, and a model policy passed per Agent call.
- **Security.**
  - Trust-on-init for data dirs, with a secret token and refusal of git-tracked dirs.
  - Sensitive-path exclusion; redaction at every persistence boundary.
  - O_NOFOLLOW logs, `umask 077`.
  - Shell-safe briefs; sanitised fences.
- **HUD (statusline).** The three line layout (identity and git symbols; model, limits and session; activity counters), the execution line, and the minimal/focused/full presets rendered from real payload shapes (unit, e2e and 23 golden fixtures compared byte for byte): git symbols from a real repository, right end field dropping on narrow terminals, glyph modes, `NO_COLOR`, sanitised text, unavailable values shown as `?` or `n/a`. Install and uninstall with backup, refusal, and preservation of the original on reinstall; `refreshInterval` from config. An update-safe shim follows plugin updates (tested with a simulated new version path). Every metric's source is in `docs/STATUSLINE_DATA_SOURCES.md`, generated from code and test-enforced.
- **Session telemetry (live, 2026-11-30).** In a real interactive Claude Code 2.1.332 session (this feature's own development session, plugin loaded from the working tree), the async hooks had recorded, at the time of writing, 103 tool calls (including a subagent's own calls), a subagent's SubagentStart/SubagentStop, the session resume, and 112 Kilamu hook executions with no failure. Deduplication, out-of-order delivery, concurrency, session isolation, retention and corruption recovery are covered by tests.
- **Terminal Intelligence.** `kilamu hud show|watch|log|preset|verbosity|diagnostics|reset|setup|uninstall` (e2e), the session banner (`systemMessage`), and the session activity in `kilamu report`.
- **Session attribution through `CLAUDE_ENV_FILE` (live, 2026-11-30).** In the same interactive session, `KILAMU_SESSION_ID` in the Bash environment equalled the session's id.
- **Diagnostics.** `kilamu doctor` covers capabilities, storage, schema, integrity and statusline, and exits non-zero on failure.
- **The orchestrate skill driven by a model end-to-end (live, 2026-11-29).** A headless `claude -p` session (sonnet, 0.18 USD, 17 turns) given `/kilamu-code:orchestrate` and the four-feature fixture planned four tasks. Kilamu chose SUBAGENT mode, `kilamu verify` took all four tasks to VERIFIED with stored evidence runs, the execution ended COMPLETED, `npm test` passed 20/20, and `test/` was untouched. In that first run the model implemented the tasks before writing the plan, so the chosen mode was never used. After the skill was changed to plan before editing (and `plan create` started noting pre-existing changes), a second run planned first and followed SUBAGENT mode: 4 `kilamu-code:developer` subagents (three in parallel, then the fourth), each submitting and verifying its own task; 4/4 VERIFIED, COMPLETED, `npm test` 20/20, 0.34 USD.
- **PostToolUse compression of Bash output (live, 2026-11-29).** Opt-in. With the fix to the output shape, a headless session saw the compressed summary in place of 13 KB of output and answered from it correctly. Output at Claude Code's read-back cap (30,000 characters) is left to Claude Code, which saves the full output to a file.
- **SessionEnd hook (live, 2026-11-29).** It recorded its marker in 3 of 4 headless sessions. In one 2-turn `-p` session it did not, most likely because the process exited first.

### IMPLEMENTED BUT NOT FULLY VERIFIED
- **TEAM mode in a live interactive Agent Teams session.** Selection logic and the TaskCompleted gate are tested; live teammates were not spawned under Kilamu.
- **Statusline and session banner in a live interactive session.** Tested with real payload shapes and real hook payloads; the HUD statusline was not installed in a live UI, and the banner (`systemMessage`) was not yet observed in one.
- **Telemetry for MCP calls, the Skill tool, teammates, `UserPromptExpansion` and `PostCompact`.** Built on the documented payload fields (and, for the Skill tool, field names confirmed from transcripts); none of these occurred in the live session above.
- **Windows.** CI runs the full test suite on Windows × Node 22. No live Claude Code session on Windows yet. `.cmd` tools other than npm/npx cannot be verification commands; see KNOWN_ISSUES.md.
- **Session-start engagement hint (ADR-016).** On by default. In one probe the model then invoked `orchestrate` on its own (+14% cost on that task, n = 1). Not measured at scale: the paid run was dropped on 2026-11-29, and Kilamu makes no cost-saving claim.
- **Explicit-invocation A/B arm** (`--arms A,B,C`). It works in `-p` mode (probe), but no full run used it.

### PARTIALLY IMPLEMENTED
- **Duplicate-read tracking.** An opt-in Read hook records reads, and `kilamu usage` reports repeats (MEASURED). The behaviour is tested end-to-end through the shell gate. Not observed live. Nothing tells the model a file is unchanged yet (ADR-017).
- **Knowledge graph depth.** Tree-sitter covers TS/JS and Python (ADR-019); other languages are heuristic. The call graph covers TS/JS and Python only, and only calls that resolve locally or through a named or namespace import. ORM and schema mapping covers Django, SQLAlchemy, Prisma, TypeORM, ActiveRecord, JPA/Hibernate, Eloquent (with Laravel migrations) and Doctrine (PHP 8 attributes). YAML, TOML and JSON cover top-level keys and dependencies only.
- **Tool intelligence.** Discovery covers project `.mcp.json` only, by name and transport. Recommendations come from keyword heuristics. A result cache API exists but is unused by commands.

### PLANNED
- Worktree isolation for TEAM writers.
- Re-planning of active executions.

### BLOCKED (platform)
- Per-agent token or cost attribution: not exposed by Claude Code.
- Agent Teams in headless `-p` mode: teams do not form there.

## Security findings
- **Round 1:** an independent security review found 2 HIGH, 6 MEDIUM and 4 LOW issues. The architecture review found D1–D11; the code review found 4 HIGH and 13 MEDIUM issues. All HIGH and MEDIUM items were fixed with regression tests (`tests/e2e/review-regressions.test.ts`, `tests/unit/verification/policy.test.ts`, `tests/unit/core/*`, new cases in `tests/unit/execution/*`). A flaky trust test then revealed that inode identity is reusable, so trust is now bound to a secret token (ADR-013).
- **Round 2:** an independent security and architecture re-review confirmed the round-1 fixes and found more issues:
  - **Security:**
    - inline code through `node --test --test-reporter=data:…`, plus plugin/reporter flags and remote Maven goals;
    - symlink-following temp writes during `init` adoption and statusline install;
    - an unredacted owner field;
    - symlinks bypassing the sensitive-path check.
  - **Architecture:**
    - tasks attributed to the wrong session through shared state;
    - an end marker that was never cleared;
    - ambiguous execution resolution with several ACTIVE executions;
    - verify-first work not holding its files;
    - memory evidence that accepted any artifact;
    - doc overclaims.

  All are fixed and regression-tested. The changes: URL/specifier and code-loading-flag bans; symlink-safe `fsx` writes; explicit `KILAMU_SESSION_ID` exported through `CLAUDE_ENV_FILE`; never guessing ownership; execution-qualified briefs and tags; refusal of implicit resolution when ambiguous.
- **Documented residual risks:**
  - Verification runners execute project code, which is not a sandbox.
  - Attester identity is self-declared.
  - Regex redaction and injection detection are heuristic.
  - `file_contains` ReDoS is possible.

## Benchmarks (local, no model calls)
Median of 5 runs on this repository:
- **Incremental re-index:** about 0.3 s.
- **Context packs:** a 6K-token pack carries about 25% of the tokens of the naive "read every contributing file" baseline (ESTIMATED). Sufficiency was not measured.
- **Log compression:** 3/3 synthetic failure logs had the failure extracted, at ratios from 0.003 to 0.066.

## A/B benchmark (model calls, 2026-11-26)
- 3 fixture tasks × 3 runs × 2 arms on `sonnet`. Both arms verified 9/9.
- Small tasks (feature, refactor): Kilamu is **worse**, at +2.5% and +3.7% median cost and about +2K tokens per session of always-on overhead.
- Bugfix: Kilamu has −1.6% median cost, but the spread is dominated by one arm-A outlier with a large prompt-cache write.
- Kilamu's orchestration never engaged: 0 subagents in either arm.

## A/B benchmark v2 (model calls, 2026-11-26 to 29)
- 7 tasks × 5 runs × 2 arms on `sonnet`, with `--isolate` and seeded arm order. Both arms verified 35/35.
- Kilamu is **worse on every task**: median cost +2.0% (security-fix) to +19.7% (refactor-rename), and +6.9% in total.
- Kilamu engaged in **0/35** sessions, including the multi-deliverable task, so this measures its always-on overhead only.
- The run was interrupted by the account usage limit after 26 trials and finished with `--resume`.

Kilamu makes no cost-saving claim. The plugin as measured costs more; its value is verified, tracked, recoverable work. See `docs/COST_ENGINE.md`.

## Prioritised remaining work
See `TASKS.md` → "Next up".
