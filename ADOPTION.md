# Adoption matrix: OMC and ECC components (wave 1)

Sources and licences: `REFERENCES.md`. Kilamu status with evidence: `docs/adoption/PRACTICES_STATUS.md`.
Every copied or closely adapted file carries a provenance header and a row in `THIRD_PARTY_NOTICES.md`.
SHAs: OMC `a1ae209c`, ECC `4adeee67` (full SHAs in `REFERENCES.md`).

Decisions: COPY (verbatim apart from the header), ADAPT (copied logic changed to fit Kilamu),
REIMPLEMENT (idea only, Kilamu code), SKIP. This wave allows at most 8 COPY or ADAPT items; it has 3.

## Wave 1

| # | Component | Source path @ SHA | Licence | Kilamu status | Decision | Why Kilamu needs it (gap or better) | Review result | Target path | Zero cost test | State |
|---|---|---|---|---|---|---|---|---|---|---|
| A1 | Hook profiles and per-hook disable list | ECC `scripts/lib/hook-flags.js` @ 4adeee67 | MIT | PARTIAL | ADAPT | Gap: Kilamu has one switch per hook family; adopted checks need to be off by default and selectable one by one | PASS: reads env and one JSON file; no network, no writes, no shell, no `~/.claude`, no telemetry, no persistence. Dropped: the ECC plugin-root `ecc/setup.json` lookup and the diagnostic printer | `src/adopted/flags.ts`, `src/adopted/pretool-main.ts`, `hooks/adopted-pretool.sh`, `adopted` section in `src/core/config.ts` | `tests/adopted/flags.test.ts` | see PROGRESS.md |
| A2 | Linter and formatter config protection | ECC `scripts/hooks/config-protection.js` @ 4adeee67 | MIT | MISSING | ADAPT | Gap: an agent can weaken `.eslintrc`, `prettier.config.*` and their ignore files to make checks pass; Kilamu's guard does not cover them | PASS: stdin and `lstat` only; no network, no writes, no shell, no telemetry. Changed: block becomes Kilamu `ask` (`deny` under the strict profile); the ECC recovery hint helper is dropped | `src/adopted/config-protection.ts` | `tests/adopted/config-protection.test.ts` | see PROGRESS.md |
| A3 | Git hook bypass check (`--no-verify`, `core.hooksPath`) | idea from ECC `scripts/hooks/block-no-verify.js` @ 4adeee67 | MIT (idea only) | MISSING | REIMPLEMENT | Gap: skipping pre-commit and pre-push hooks silently skips the project's own checks | Source not copied: 1516 lines with a static shell model, far above the size limit for one commit. Kilamu writes a small word-level check | `src/adopted/no-verify.ts` | `tests/adopted/no-verify.test.ts` | see PROGRESS.md |
| A4 | One loop per worktree (exclusive lock with stale detection) | OMC `src/tools/python-repl/session-lock.ts` @ a1ae209c | MIT | MISSING | ADAPT | Gap: nothing stops two orchestrator loops from driving one worktree | PASS with changes: the source runs `ps` and `powershell` through `execFile` (fixed programs, integer pid); the adaptation uses `process.kill(pid, 0)` and `/proc/<pid>/stat` instead, so no subprocess at all. Added: owner token and heartbeat TTL, because Kilamu's CLI processes are short lived | `src/adopted/loop-lock.ts`, `kilamu loop` | `tests/adopted/loop-lock.test.ts` | see PROGRESS.md |
| A5 | Notice audit | Kilamu original (mission Phase 3) | n/a | MISSING | n/a | Fails the check suite when a copied file lacks its header or its notice row | n/a | `scripts/check_notices.py` | run in `scripts/check_all.sh`, plus `tests/adopted/notices.test.ts` | see PROGRESS.md |

## Later (with reason)

| Component | Source | Reason it waits |
|---|---|---|
| Install ownership manifest, repair, uninstall by hash | ECC `scripts/lib/install-state.js` (384 lines, needs `install/claude-settings`, `atomic-write`) | Kilamu writes almost everything under `.kilamu/` (one gitignored tree) and keeps a backup for its only outside write (statusline). A manifest is worth it once Kilamu writes more files outside `.kilamu/`. Would be REIMPLEMENT: the source depends on ECC's install target model |
| Duplicate install detection | ECC doctor | Depends on the manifest above |
| General correctness reviewer agent | ECC `agents/code-reviewer.md` (323 lines) | Adds an agent and about 3k prompt tokens; Kilamu's review skill already reviews small diffs itself and uses read-only security and verifier agents. Needs evidence of a gap first |
| Configuration security scan | ECC AgentShield | Not in the repo (external `npx ecc-agentshield`); copying is impossible and installing is forbidden. Would be REIMPLEMENT |
| Lookout wrapper and substitution parsers | OMC `src/features/lookout/` | Would strengthen `src/safety/guard.ts`, the file that holds Kilamu's safety rails: needs the founder's approval first |
| Candidate skills from repeated wins | ECC continuous learning | Kilamu already promotes patterns to memory with a confidence threshold; skill file generation is a separate, lower value step |
| Config hook wiring health | ECC `scripts/config-health.py` | Reads `~/.claude` settings by design; Kilamu must not touch user-level config |

## Skipped

| Component | Source | Reason |
|---|---|---|
| Paid judgment services, multi-provider advisors, Codex and Gemini CLIs | OMC, ECC | Cost, API keys, network |
| tmux worker panes, rate limit auto resume | OMC | Background processes break the no persistence rail |
| Telegram, Discord, Slack, webhook notifications | OMC, ECC | Network |
| Auto update (`ecc/scripts/auto-update.js`), telemetry, diagnostic uploads | ECC | Network and persistence |
| Agent catalogues (ECC 72 agents, 328 skills; OMC 19 agents, 85 skills) | both | More components without a measured gap make Kilamu worse, not better |
| Verify loop, goal artifacts, staged pipeline, state dir, session resume, HUD, doctor | OMC, ECC | Kilamu already HAS them (`docs/adoption/PRACTICES_STATUS.md` rows 1, 2, 5, 6, 11, 17, 18) |
| `skills/osint-investigation` | ECC | CC BY-SA 4.0: DO NOT COPY |
| `skills/context-and-decisions` | ECC | MIT under a different holder (Matt Pocock); not needed |
