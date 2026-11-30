# Kilamu Code — Progress Report (0.1.0)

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
- **HUD (statusline).** Presets minimal/focused/full rendered from real payload shapes (unit and e2e): versions, git, model, effort, context, usage windows, cost, cache, telemetry counters, execution; width wrapping, glyph modes, `NO_COLOR`, sanitised text, unavailable values hidden or `n/a`. Install and uninstall with backup, refusal, and preservation of the original on reinstall; `refreshInterval` from config. An update-safe shim follows plugin updates (tested with a simulated new version path). Every metric's source is in `docs/STATUSLINE_DATA_SOURCES.md`, generated from code and test-enforced.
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
