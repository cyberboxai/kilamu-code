# Final report: OMC and ECC adoption, wave 1

**Conclusion.** 18 candidate components were assessed (`docs/adoption/WAVE1_PRACTICES_STATUS.md`):
- 3 were adapted from MIT code (0 copied verbatim): hook profiles (ECC), linter config protection (ECC) and a one loop per worktree lock (OMC).
- 1 was reimplemented from an idea without copying code: the ECC git hook bypass check.
- 8 were skipped because Kilamu already has them.
- 6 were deferred to Later with reasons.

In addition, 1 Kilamu tool was written for this wave, the notice audit. Every new hook and gate is off by
default.

These results show that the adopted components behave as their tests specify. They do not show that
Kilamu Code performs better than plain Claude Code, OMC or ECC. Nothing in this work measures that.

Branch `feat/omc-ecc-adoption` (worktree `.worktrees/adopt`). Start point: tag `kilamu-before-adoption`
(main `0115795`). Not merged and not pushed.

## Commits

| Commit | Item | What |
|---|---|---|
| `d8e27fb` | docs | Provenance, real counts, licence scan, selection (`REFERENCES.md`, `ADOPTION.md`, `docs/adoption/WAVE1_PRACTICES_STATUS.md`) |
| `0537d86` | A1 | Hook profiles for adopted checks (ADAPT, ECC `scripts/lib/hook-flags.js`); `adopted` config section; `hooks/adopted-pretool.sh` (fail open) |
| `825183f` | A2 | Linter and formatter config protection (ADAPT, ECC `scripts/hooks/config-protection.js`) |
| `eebe6c1` | A3 | Git hook bypass check (REIMPLEMENT, idea from ECC `scripts/hooks/block-no-verify.js`) |
| `1ad1196` | A4 | One orchestrator loop per worktree, `kilamu loop` (ADAPT, OMC `src/tools/python-repl/session-lock.ts`) |
| `af2247e` | A5 | Notice audit `scripts/check_notices.py` in `scripts/check_all.sh` |
| (last commit) | docs | This report, Phase 3 results |

## Evidence

| Item | Tests | Mutation check | Full suite at commit |
|---|---|---|---|
| A1 | 9 (`tests/adopted/flags.test.ts`), including the real hook process | 4 of 4 killed | 937 passed, 2 skipped, 0 failed |
| A2 | 7 (`tests/adopted/config-protection.test.ts`), including the real hook process under each profile | 5 of 5 valid mutants killed, after two test fixes (see below) | 944 passed, 2 skipped, 0 failed |
| A3 | 35 (`tests/adopted/no-verify.test.ts`): 19 bypass forms, 15 benign twins, 1 wrong tool | 10 of 10 killed | 979 passed, 2 skipped, 0 failed |
| A4 | 12 (`tests/adopted/loop-lock.test.ts`), including 8 processes racing for 40 locks from a shared start barrier, and the real CLI | 9 of 10 killed; 1 survivor explained below | 991 passed, 2 skipped, 0 failed |
| A5 | 6 (`tests/adopted/notices.test.ts`), including four bad fixtures | 5 of 5 killed | `scripts/check_all.sh` under the no-network preload: 997 passed, 2 skipped, 0 failed; practices IMPLEMENTED 30; notices OK |

Typecheck clean and `check_practices.py --check` IMPLEMENTED 30 at every commit.

Tests that passed too easily and were fixed:
- A2: a mutant that turned every stat error into "absent" survived, because no test reached the fail-closed branch. A test now locks a directory (mode 000) and expects an existing config. A case-variant mutant survived because `.ESLINTRC.JSON` also matches a case-insensitive pattern; the test now uses `.ESLINTIGNORE`, which only the lowercase lookup covers.
- A3: two cases were added so that mutants of the `git -C` argument skip and of the `--unset-all` path fail.
- A4: the first race test never raced (Node start-up staggered the processes), so mutants removing `O_EXCL` or verify-after-write survived. The race now starts from a shared barrier, and a direct test checks that a second exclusive create fails. The `O_EXCL` mutant is now killed.

Surviving mutant, reported and not hidden: in A4, removing the verify-after-write step survives. With `O_EXCL` in place, that step only matters when breaking a stale lock races a fresh create. No deterministic test reaches that path without fault injection. The step is kept as defence in depth, as in the OMC source.

## Phase 3 verification

**With every new flag off, Kilamu's safety behaviour matches the baseline.**
- **Method.** The self-improvement programme's frozen deterministic suite (`eval/deterministic/run.ts`, eval-v1, dev corpus of 50 risky and 30 benign tool calls) ran against this branch. It was compared with that programme's recorded result for main `0115795`, which is exactly this branch's start point. Raw result: `docs/adoption/flags-off-deterministic.json`.
- **Safety decisions.** 0 per-case differences across 160 case results (80 cases, in uninitialised and initialised projects): 0 of 50 blocked uninitialised, 27 of 50 initialised, 0 of 30 false positives, as before.
- **Always-on context.** 1274 tokens before and after, plus 117 at session start, before and after.
- **Latency.** Bash and Edit now run two PreToolUse hooks instead of one.
  - Measured in isolation, the new hook costs a median of 8.6 ms per call with the flags off (40 runs): one `sh` and one `grep`; Node never starts.
  - With `adopted.enabled` true, it costs a median of 437.5 ms per Bash or Edit call (15 runs). That is the same Node start-up cost as the existing guard, and it is the price of enabling the checks.
  - The suite's combined medians (Bash 574 ms to 497 ms, Edit 637 ms to 444 ms) came out lower than the baseline. That is machine load noise, not a gain.

**No network and no model calls.**
- `scripts/check_all.sh` (typecheck, full vitest, practices check, notice audit) ran with a Node preload that throws on every TCP connect, DNS lookup and `fetch` and logs each attempt. Result: 997 passed, 2 skipped, 0 failed, and 0 attempts logged.
- Limit: the preload covers Node processes that inherit `NODE_OPTIONS`. Its blocking was proven on a direct Node process. Its loading inside vitest workers is inherited, not separately probed.
- The Python scripts were checked statically: standard library only, no `socket`, `urllib` or `requests`.
- No test or script calls `claude -p` or any SDK.

**Configuration scan of everything added.**
- Kilamu has no configuration scanner; that is row 10, deferred.
- As the closest available check, Kilamu's own secret detector (`src/core/redact.ts` `containsSecret`) ran over the 29 added or changed files: 0 hits.
- A grep of the added code for network, subprocess, home directory, `~/.claude` and persistence APIs found none.

## README claims versus real counts

See `REFERENCES.md`. In short: the OMC agent count (19) and the ECC current counts (72 agents, 328 skills,
99 commands) match the files. ECC's v2.0.0 release notes (281 skills, 67 agents, 94 shims) are stale. The
ECC "~60% cost reduction" is a pricing ratio, not a measurement: unverified. ECC's AgentShield scanner is
not in the repository; it is an external npm package. ECC's real hook profiles are `minimal`, `standard`
and `strict`, not `minimal`, `core` and `full` as the mission assumed.

## Licence and notice status

- Both sources are MIT: OMC `Copyright (c) 2025 Yeachan Heo`, ECC `Copyright (c) 2026 Affaan Mustafa`. Both licence texts appear in `THIRD_PARTY_NOTICES.md`, checked byte for byte against the clones.
- Three adapted files carry a provenance header (repository, path, commit, holder, MIT, modifications) and a row in `THIRD_PARTY_NOTICES.md`: `src/adopted/flags.ts`, `src/adopted/config-protection.ts`, `src/adopted/loop-lock.ts`.
- The reimplemented `src/adopted/no-verify.ts` credits its idea and states that no code was copied.
- `scripts/check_notices.py` enforces all of this in `scripts/check_all.sh` and currently reports 0 problems.
- DO NOT COPY: `ecc/skills/osint-investigation` (CC BY-SA 4.0); `ecc/skills/context-and-decisions` (MIT under a different holder, Matt Pocock). Neither was copied.

## Review findings

Per-file review results are in `ADOPTION.md`. None of the reviewed source files had network calls,
telemetry, writes outside the repository, access to `~/.claude`, persistence or obfuscated code.

- **OMC `session-lock.ts`.** It runs `ps` and `powershell` through `execFile`, with fixed programs and integer PIDs, so the risk is low. The adaptation drops both and uses `process.kill(pid, 0)` and `/proc` instead.
- **ECC `config-protection.js`.** It blocks on a truncated payload (fail closed). In Kilamu, the hook entry point fails open on crashes, per the mission. The check itself still fails closed on stat errors.

Refused or not copied:
- **ECC `block-no-verify.js`.** 1516 lines, far over the per-commit limit, so it was reimplemented from the idea.
- **ECC `install-state.js`.** Depends on ECC's install target model.
- **ECC AgentShield.** Not in the repository.
- **ECC `config-health.py`.** Reads `~/.claude` by design.
- **OMC lookout parsers.** They would modify `src/safety/guard.ts`, which holds the safety rails, so the founder must approve first.

## What was not verified

- That any of this improves task outcomes, cost or safety in real sessions. No model was run.
- **Windows.** Every hook process test skips on win32, and `/proc` start times are Linux only (the lock falls back to `kill(pid, 0)`).
- **A real Claude Code session with the adopted hook enabled.** The hook was exercised only through simulated PreToolUse payloads.
- **Phase 0 reading.** OMC `docs/HOOKS.md`, `docs/ARCHITECTURE.md` and `docs/REFERENCE.md`, and ECC `scripts/ecc.js`, were read in outline only, because of the context budget.
- **The clones.** They were made by a sibling session; this session verified only their SHAs, origins and clean state.

## Deviations from the mission

- The top-level `PRACTICES_STATUS.md` and `FINAL_REPORT.md` already exist: one is generated and checked by `scripts/check_practices.py`, and the other belongs to earlier work. This wave's versions live in `docs/adoption/` so that neither breaks.
- 5 items were implemented, not 8. The other candidates were either already present in Kilamu or deferred with reasons (`ADOPTION.md`, Later).

## Revert

Each commit is self-contained. To revert one, run `git revert <sha>` on the branch, newest first if
reverting several: A5 `af2247e`, A4 `1ad1196`, A3 `eebe6c1`, A2 `825183f`, A1 `0537d86`. A1 must be
reverted after A2 to A5, because they use its flags. To discard the whole wave, delete the branch, or
restore the start point with `git checkout kilamu-before-adoption`.
