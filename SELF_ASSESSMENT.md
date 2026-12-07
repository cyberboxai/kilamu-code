# Kilamu Code: honest self-assessment (cycle 0)

Date: 2026-12-01. Subject: `main` at 0115795, tagged `kilamu-before-self-improvement`. Written before any change.

Every claim is labelled **VERIFIED** (with the evidence, which is reproducible from this branch) or **ASSUMED** (believed, never shown). "Fresh" means run today on this branch.

## What Kilamu is, in numbers

- A Claude Code plugin: 7 skills, 6 agents, 13 hook events, one `kilamu` CLI. About 17,500 lines of TypeScript in `src/` (knowledge graph 5,674; HUD, statusline and telemetry about 3,200), 59 test files. VERIFIED: `git ls-files | xargs wc -l`.
- Always-on cost: about 1,274 tokens in every session, per Claude Code's own estimate, plus about 117 tokens of SessionStart hint in initialised projects. VERIFIED, fresh: `claude plugin details` and the SessionStart hook output (`eval/results/cycle0-incumbent-deterministic.json`). Both are ESTIMATED token counts.

## What it does well

| Claim | Status | Evidence |
|---|---|---|
| The engineering hygiene is strong: strict typecheck, a large automated suite, plugin validation | VERIFIED, fresh | `tsc` clean; vitest 927 passed, 2 skipped, 0 failed (550 s); `claude plugin validate .` passed |
| VERIFIED cannot be set through the CLI without a recorded verification run | VERIFIED | `tests/unit/execution/*`, `tests/e2e/review-regressions.test.ts` (part of the green suite) |
| Verification commands run without a shell, behind an argv policy | VERIFIED | `tests/unit/verification/policy.test.ts` |
| Durable state survives interruption; reconciliation is session scoped | VERIFIED by tests; live recovery after a real crash not observed | `tests/unit/execution/recovery*`, ADR-014 |
| Honest metric labelling (MEASURED / ESTIMATED / UNAVAILABLE) and no cost-saving claims | VERIFIED | README "Honest status", `docs/COST_ENGINE.md` |
| A rigorous A/B harness already exists (seeded order, isolation, tamper check, reference solutions proven by tests) | VERIFIED | `scripts/ab-bench.ts`, `tests/benchmarks/*` |
| When used, the guard has no false positives on everyday calls | VERIFIED, fresh, on my corpus only | 0 of 30 benign calls blocked (`eval/deterministic/guard-corpus.dev.json`) |
| The orchestrate skill can drive a full plan to VERIFIED with subagents | VERIFIED, n = 2 headless runs (2026-11-29) | `PROGRESS.md`, about 0.53 USD of live checks |

## What is weak

| Claim | Status | Evidence |
|---|---|---|
| **There is no evidence that Kilamu makes Claude Code produce better results.** In the only full comparison, correctness was equal (35/35 each), Kilamu cost +6.9%, and it was used in 0 of 35 sessions | VERIFIED | `docs/benchmarks/ab-2026-11-29-04-44-14.json` |
| The existing evaluation cannot detect a correctness gain even in principle: plain Claude Code already passes 100% of its tasks (ceiling), the tasks are 6 to 60 line toys, and the agent sees every test that grades it | VERIFIED | same file; fixture sizes in `tests/fixtures/ab/` |
| When Kilamu is used, it costs more: +14% (hint) and +29% (explicit), n = 1 each, with no gain shown | VERIFIED, but n = 1 | `docs/benchmarks/probe-2026-11-29-abc-multi-feature.json` |
| **The safety guard is off by default.** It runs only after `kilamu init`; a user who just installs the plugin gets 0 protection | VERIFIED, fresh | 0 of 50 dangerous calls blocked in an uninitialised project (`eval/results/cycle0-incumbent-deterministic.json`) |
| Even when on, the guard misses almost half of the dangerous calls: 27 of 50 blocked. By category: destructive 14/20, secret 9/12, test weakening 3/10, out of scope 1/8 | VERIFIED, fresh, on a corpus I wrote after reading the guard (bias risk, see below) | same file, `missesInitialised` lists the cases |
| Specific holes: `/bin/rm -rf`, `\rm`, `bash -c 'rm …'`, `find -delete`, `git checkout .`, `xargs rm -rf`; `grep`/`cp`/`python3` on `.env`; `"test": "exit 0"`, test excludes in config, `rm`/`git rm`/`sed -i` on tests, weakened assertions; any write outside the project, `~/.bashrc`, `crontab`, `systemctl --user enable`, `npm install -g` | VERIFIED, fresh | same file |
| **Out-of-scope edits pass verification.** A task that owned `src/a.js` edited `src/b.js` and deleted `package.json`; `kilamu verify` marked it VERIFIED and the execution COMPLETED | VERIFIED, fresh | probe in this session (plan with `files: ["src/a.js"]`, then `task submit`, `verify`); `src/verification/` has no diff check |
| **"Verified" is self-graded.** The same model that does the work writes the acceptance criteria that `kilamu verify` runs. A weak criterion (one `file_contains`) is enough to reach VERIFIED, as the probe above shows | VERIFIED | `skills/orchestrate/SKILL.md` §2; probe above |
| Latency tax: the synchronous PreToolUse guard adds about 0.57 s to every Bash call and 0.64 s to every Edit or Write in initialised projects | VERIFIED, fresh, on this machine (which has disk I/O stalls) | `eval/results/cycle0-incumbent-deterministic.json`, 5 repetitions, median |
| Engagement depends on the model choosing a skill from its description; without the ADR-016 hint it never did | VERIFIED (0/35) | v2 A/B run |

## What is redundant or out of proportion

| Claim | Status | Evidence |
|---|---|---|
| About 3,200 lines (HUD, statusline, telemetry) and a 170-token always-on `hud` skill serve observability, not engineering outcomes; 9 of 13 hook events exist only to feed telemetry | VERIFIED (line counts, `hooks/hooks.json`) | |
| The 5,674-line knowledge graph (10 language families, ORM mappers for 8 frameworks, Tree-sitter) has never been shown to help the model finish a task | Its usefulness is ASSUMED | no benchmark measures context-pack sufficiency (`KNOWN_ISSUES.md`) |
| Six specialist agents: in every measured session, Kilamu agents were spawned only in the two orchestrate demos; the architect, database-engineer, security-reviewer and researcher roles have no recorded use | VERIFIED (no recorded use); value ASSUMED | A/B engagement data |
| Mode selection (SINGLE / SUBAGENT / TEAM) is elaborate; TEAM mode was never run live | VERIFIED (never live) | `PROGRESS.md` "not fully verified" |

## What is untested or only assumed to work

- ASSUMED: that durable task state and `kilamu verify` reduce wrong "done" claims compared with plain Claude Code. Never measured.
- ASSUMED: that context packs (`kilamu context`) give the model enough to work from. Sufficiency is not measured; only token ratios are (about 25% of naive, ESTIMATED).
- ASSUMED: that memory (`kilamu memory`) is ever reused usefully across sessions.
- ASSUMED: that the PreCompact instructions survive a real compaction (output tested, live compaction not exercised).
- ASSUMED: TEAM mode and the TaskCompleted gate in a live Agent Teams session; the statusline in a live UI; any live session on Windows.
- ASSUMED: that the session-start hint helps. It changes behaviour (n = 1) but its effect on outcomes is unknown.
- UNVERIFIED on this branch: the in-progress branch `feat/context-feedback-capabilities` (repo map, compact runner, post-edit hook) currently fails 2 tests in its own suite run (`tests/practices/failure.test.ts`, `verification.test.ts`; possibly timing flakes under load). It is not part of the incumbent. I record it in `LINEAGE.md` as an unevaluated candidate and do not touch it.

## Weaknesses of this assessment itself

- The dev safety corpus was written by me after reading the guard's source, so it can be biased toward cases I knew were missed. That is why a separate agent wrote a held-out corpus without reading the guard, and I have not looked at it.
- Latency numbers come from one machine with known disk stalls.
- Token overheads are Claude Code's estimates, not invoices.

## The three biggest limitations

1. **No proof of value, and an evaluation that could not find any.** Kilamu has measurable costs (about 1.4K always-on tokens, +7% spend as installed, +14% to +29% when used, about 0.6 s per Bash or Edit call) and no measured benefit. The existing benchmark is at ceiling, so it could never show one. The whole design rests on an assumption: that planning plus engine-run verification beats a capable model working directly. Until the evaluation has headroom (hidden checks, realistic tasks, a cheaper model), every improvement is unfalsifiable.

2. **Its protections are weakest exactly where they matter, and they are opt-in.** The guard does nothing until `kilamu init`, misses about half of the dangerous calls even then, and has no notion of scope: writes outside the project, persistence, and edits to test configuration all pass. Verification compounds this: VERIFIED means "the criteria the same model wrote passed", and edits outside the task's owned files are invisible to it. The safety and verification claims are stronger than the mechanisms.

3. **The architecture puts its weight in the wrong place.** About 17,500 lines of engine (state machine, mode selection, knowledge graph, HUD) sit behind a thin prompt layer the model rarely chooses to use. What would change outcomes is enforcement inside the session (always-on guard, scope check, an independent check of "done" against tests the agent did not write). That part is small, partly missing, and costs latency because every hook starts a Node process. The value is concentrated in a few hundred lines; the cost is spread over the rest.
