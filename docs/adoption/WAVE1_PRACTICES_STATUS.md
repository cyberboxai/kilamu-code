# Kilamu status per candidate component (adoption wave 1)

Base: `main` at `0115795` (tag `kilamu-before-adoption`). The top-level `PRACTICES_STATUS.md` is a
different, generated file (`scripts/check_practices.py --write`) and is left untouched; this file lives
here so the practices check keeps passing.

HAS = Kilamu already provides it. PARTIAL = some of it. MISSING = absent.

| # | Candidate | Source | Kilamu status | Evidence |
|---|---|---|---|---|
| 1 | Verify and fix loop with iteration cap, evidence before done | OMC verification protocol | HAS | `src/verification/engine.ts:77` binds each run to the attempt it verified; `execution.maxRetries` 0..5 in `src/core/config.ts`; `src/execution/progress.ts:8` blocks attempts that made no progress |
| 2 | Goal, checkpoint and evidence artifacts | OMC `.omc/state`, plans | HAS | durable task state in `.kilamu/state/execution.db`; artifacts in `.kilamu/artifacts` (`src/core/paths.ts:41-55`) |
| 3 | Pre-flight danger scan ("lookout") | OMC `src/features/lookout/` | HAS (core), PARTIAL (coverage) | `src/safety/guard.ts:80` evaluates every Bash command before it runs; no rule for git hook bypass (`--no-verify`, `core.hooksPath`) and none for linter config edits (`grep` finds neither) |
| 4 | One loop authority per worktree | OMC `src/tools/python-repl/session-lock.ts` | MISSING | no exclusive lock in `src/` (`grep "O_EXCL\|'wx'"` finds none) |
| 5 | Local-first state, overridable, gitignored | OMC state dir | HAS | `KILAMU_DATA_DIR` override (`src/core/paths.ts:41`), generated `.kilamu/.gitignore` ignores everything (`src/core/paths.ts:58-62`) |
| 6 | Staged pipeline plan, execute, verify, fix | OMC autopilot | HAS | `skills/orchestrate`, `kilamu task start/submit`, `kilamu verify` |
| 7 | Fresh-context, read-only reviewer | ECC `agents/code-reviewer.md` | PARTIAL | `agents/security-reviewer.md:4` and `agents/verifier.md:4` are read-only (no Edit/Write); `skills/review/SKILL.md:9` gives reviewers only their scope; there is no general correctness reviewer agent |
| 8 | Hook profiles and per-hook disable | ECC `scripts/lib/hook-flags.js` | PARTIAL | one global switch per hook family (`KILAMU_GUARD=off`, `telemetry.enabled`); no profile and no per-hook disable list |
| 9 | Install ownership manifest, doctor, repair, uninstall | ECC `scripts/lib/install-state.js`, `scripts/ecc.js` | PARTIAL | `kilamu doctor` exists; `kilamu statusline uninstall` restores a backup (`src/cli/statusline.ts:224`); no manifest of written files with hashes |
| 10 | Configuration security scan | ECC AgentShield | MISSING | the ECC scanner is not in its repo (external `npx ecc-agentshield`), so there is nothing to copy |
| 11 | Session save and resume | ECC session manager | HAS | `pre-compact` and `session-end` hooks (`src/cli/hooks.ts:127,200-203`), `skills/resume` |
| 12 | Context budget per prompt and handoff | ECC | HAS | `context.defaultBudgetTokens`, handoff `context_budget_tokens` (`tests/practices/handoff.test.ts:79`) |
| 13 | Candidate skills from repeated wins | ECC continuous learning | PARTIAL | memory promotion needs `memory.promotionConfidence` (`src/core/config.ts`), pattern memory, no skill files |
| 14 | Duplicate install detection | ECC doctor | MISSING | not checked by `kilamu doctor` |
| 15 | Linter and formatter config protection | ECC `scripts/hooks/config-protection.js` | MISSING | no rule in `src/safety/guard.ts` for `.eslintrc*`, `prettier.config.*` and similar |
| 16 | Git hook bypass block | ECC `scripts/hooks/block-no-verify.js` | MISSING | `src/safety/guard.ts:66-78` checks force push, reset, clean, branch delete, discard, stash drop, history rewrite; not `--no-verify` |
| 17 | HUD statusline | OMC `src/hud` | HAS | `kilamu hud`, `kilamu statusline` |
| 18 | Doctor | OMC `scripts/omc-doctor.mjs` | HAS | `src/observability/doctor.ts` |
