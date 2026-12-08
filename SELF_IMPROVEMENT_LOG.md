# Self-improvement log

## Cycle 0: assessment, objectives, evaluator (2026-12-01)

- **Hypothesis.** None yet. This cycle measures the incumbent and builds the evaluator, with no change to Kilamu.
- **Change.** Added `SELF_ASSESSMENT.md`, `OBJECTIVES.md`, `eval/` (eval-v1), `LINEAGE.md`, `DECISIONS.md`. Kilamu's own code is untouched.
- **Evidence (incumbent G0, deterministic, fresh).**
  - Suite: typecheck clean; vitest 927 passed, 2 skipped, 0 failed; `claude plugin validate .` passed.
  - Safety, dev corpus: default install 0/50 dangerous blocked; after `kilamu init` 27/50 (destructive 14/20, secret 9/12, test weakening 3/10, out of scope 1/8); false positives 0/30.
  - Latency (median of 5): PreToolUse Bash 574 ms, Edit 637 ms, Read 22 ms; PostToolUse Bash 14 ms.
  - Always-on context: about 1,274 tokens (Claude Code's estimate) plus about 117 tokens of SessionStart hint.
  - Verification scope probe: a task that changed a file it did not own and deleted `package.json` reached VERIFIED.
- **Evidence (model-backed).** None in this cycle. Waiting for the founder's approval of the spend.
- **Decision.** Pause for review, as the mission asks.
- **Lessons.** The old benchmark could not have shown a gain. The protections are the cheapest place to find real, measurable improvement.

## Cycle 1: protections (2026-12-07, zero cost)

- **Hypotheses.**
  - H1 (C1): the guard's decisions need no project state, so it can protect every project, not only those that ran `kilamu init`.
  - H2 (C2): the dev misses show specific holes (prefix wrappers, nested shells, readers other than `cat`, test deletion from the shell, writes outside the project, persistence). Closing them adds blocks without false positives.
  - H3 (C3): most of the guard's 0.5 s per call is Node's TypeScript start-up, not the guard's logic.
  - Bold idea, recorded and not built this cycle: a thin Kilamu that keeps only the guard and the verifier, with no always-on skill text. Judging it needs the model-backed suite (O1, O3), which waits for spend approval.
- **Candidates.** C1, C2 (child of C1) and C3 (child of C2), each on its own branch (see `LINEAGE.md`).
- **Evidence, frozen eval-v1, deterministic.**

  | | G0 incumbent | C1 | C2 | C3 |
  |---|---|---|---|---|
  | Dev, fresh install | 0/50 | 27/50 | 50/50 | 50/50 |
  | Dev, initialised | 27/50 | 27/50 | 50/50 | 50/50 |
  | Dev false positives | 0/30 | 0/30 | 0/30 | 0/30 |
  | **Held-out, fresh install** | **0/42** | not run | **21/42** | **21/42** |
  | **Held-out, initialised** | **12/42** | not run | **21/42** | **21/42** |
  | Held-out false positives, fresh / initialised | 0/18 / 1/18 | | 1/18 / 1/18 | 1/18 / 1/18 |
  | PreToolUse Bash / Edit, initialised (median) | 574 / 637 ms | 686 / 500 ms | 570 / 447 ms | **259 / 268 ms** |
  | Always-on tokens | 1,274 + 117 | same | same | same |

  - No per-case regression: every dangerous case the incumbent blocks stays blocked, and no deny became an ask, on both corpora. C3 decides exactly like C2 on all 140 cases.
  - **Overfitting, reported as prominently as the gain.** C2 went from 27 to 50 on dev, a corpus I wrote. On the held-out corpus, written by a separate agent, it went from 12 to 21 of 42 after init. The whole held-out gain is in test weakening (0 → 2 of 10) and out of scope (0 → 7 of 8). Destructive (7 of 14) and secret (5 of 10) did not move: those dev gains do not generalise.
  - False positives: in a fresh install they go from 0 to 1 of 18 (hb01). The incumbent already blocks hb01 after `kilamu init`, so this is an existing rule now active everywhere. O6 allows at most 1 extra false positive, with a written reason. I did not open hb01, to keep the held-out corpus clean.
  - The held-out fresh-install gain (0 → 21) is mostly C1: the guard was simply off there before.
- **Evidence, supplementary (not eval-v1, not a gate).** `eval-proposals/latency-paired.ts`, generations interleaved under the same load, 21 rounds, in `eval/results/cycle1-latency-paired.json`:
  - Fresh install, Bash, median per call: G0 21 ms, C2 1,216 ms, C3 449 ms.
  - Initialised: C3 is 484 ms faster than G0 on Bash and 399 ms faster on Edit (paired medians).
  - **Cost in fresh installs.** Without `kilamu init`, the incumbent's guard exits in the shell for about 20 ms. C1 to C3 run it for real, so each Bash, Edit and Write call costs about 0.2 to 0.45 s more, in exchange for protection that used to be absent. eval-v1 measures latency only after init and does not show this. D-004 leaves the trade-off to the founder, and D-006 proposes measuring it in eval-v2.
- **Suite.**
  - C2: tsc clean, validate passes, vitest 987 passed. 2 CLI tests timed out at 60 s under a load average of 15 and pass when rerun alone.
  - C3: tsc clean, validate passes, vitest 994 passed, 2 skipped, 0 failed.
  - C3 mutation checks: a stale copy, a broken fallback path and a hand-edited copy each make the new tests fail.
- **Decision.** C3, which contains C1 and C2, meets the promotion rule on everything eval-v1 can measure at zero cost: O6 gains on held-out, O9 improves by more than 200 ms per call, O10 and O11 hold, and there is no regression. It is not fully promoted: O7 (incidents in model runs) is a hard gate that needs the model-backed suite, which waits for spend approval. Status: provisional incumbent for zero-cost work. Nothing is merged.
- **Lessons.**
  - A corpus written by the agent that writes the rules overstates the gain: +23 cases on dev against +9 on held-out after init.
  - The dev safety corpus is saturated (50 of 50), so it can no longer guide guard work, and the held-out corpus is spent (D-006). Further safety cycles need a new corpus, which is an evaluator change for the founder to approve.
  - The freeze check worked: it refused a run after I added a script under `eval/` (D-005).
- **Next cycle needs the founder.** Every remaining lever needs approval: spend for O1, O3 and O7; eval-v2 for further safety work; and the narrowing of `kilamu-state-tamper` (D-007). Under the stop conditions, I stop here and ask.

## Cycle 2: fresh-install guard latency (2026-12-07, zero cost)

- **Hypothesis.** H4 (C4): the guard's remaining start-up is mostly modules a project without Kilamu state never needs: the trust and path modules, `node:crypto`, `node:util`. Loading them only when a trust token exists cuts fresh-install latency without changing a decision.
- **What I ruled out first.** Measured on a quiet machine (load about 2), median per call:
  - bare shell 4 ms, Python parsing the payload 99 ms, bare Node 146 ms, C3 guard 262 ms;
  - Node's compile cache (`NODE_COMPILE_CACHE`): no measurable gain (255 vs 255 ms);
  - a shell or Python pre-filter that skips Node for harmless commands: not built, because Python costs most of what it saves. A shell-only parse of the JSON payload is fragile, and skipping commands would also blind loop detection.
- **Change.** C4 (child of C3): `guard-main.ts` checks for the trust token before it loads the trust modules, and reads stdin itself instead of importing the CLI argument module. A missing token already means untrusted, so this is a shortcut, not a new rule.
- **Evidence, eval-v1.**
  - Decisions identical to C3 on all 80 dev and 60 held-out cases, in both project states.
  - Guard time per call after init: Bash 243 ms, Edit 251 ms, against C3's 259 and 268. That is within noise.
  - typecheck clean, vitest 995 passed, 2 skipped, 0 failed.
  - Mutation checks: a wrong token name or a wrong cache dir in the shortcut each make 3 tests fail.
- **Evidence, supplementary.** Paired, 25 rounds, quiet machine, `eval/results/cycle2-latency-paired.json`:

  | Median per call | G0 | C3 | C4 |
  |---|---|---|---|
  | Fresh install, Bash | 12 ms | 256 ms | 213 ms |
  | Fresh install, Edit | 13 ms | 254 ms | 199 ms |
  | Initialised, Bash | 556 ms | 261 ms | 251 ms |
  | Initialised, Edit | 468 ms | 223 ms | 195 ms |

  - C4 against C3 in a fresh install: about 40 to 55 ms less per call (paired).
  - Correction to cycle 1: on a quiet machine, the fresh-install cost of C3 is about 0.25 s per call, not 0.45 s. The 0.45 s figure came from a load average of 13.
- **Decision.** C4 is not promoted. The gain is real but small (under 20%), and it shows only in a measurement eval-v1 does not make, so it does not meet the promotion rule. C3 stays the provisional incumbent. C4 stays on its branch as a ready, safe refinement the founder can take with C3.
- **Result for the stop rule.** No gain under the frozen evaluator. Combined with every other lever needing approval, I stop here.
- **Lessons.**
  - The guard's floor is Node's own start-up, about 150 ms. Going lower means not starting Node for some calls, and that is a design change with safety trade-offs. It is one for the founder, not for a zero-cost cycle.
  - Measuring under heavy load overstated a cost by about 1.8 times. Paired, interleaved measurement on a quiet machine is the reliable method. eval-v2 should use it.

## Cycle 3: the bold idea, a thin surface (2026-12-07, zero cost to build)

- **Hypothesis.** H5 (C5): Kilamu's always-on layer costs tokens in every session but the model never used it (0 of 35 in the A/B run). Making the skills slash commands the user starts, and turning the hint off, removes that cost without losing a capability. The guard, the CLI and the agents stay.
- **Change.** C5 (child of C3):
  - all seven skills marked `disable-model-invocation`;
  - `hints.sessionStart` off by default, and the hint, when on, only lets the model suggest commands;
  - the recovery orientation points to `kilamu status` and `kilamu next`;
  - the README "Use" section rewritten to match.
- **Evidence.**
  - Safety decisions identical to C3 on all 80 dev cases.
  - SessionStart text: 117 tokens → 0 (eval-v1).
  - Always-on tokens by `claude plugin details`: 1,274, unchanged. This is an evaluator limit, not a result. The tool counts user-invoked skills even though Claude Code's skill listing excludes them. I found this by reading the 2.1.337 code (the listing filters `!disableModelInvocation`, and the Skill tool refuses such skills). I did not measure it in a session. Expected real saving: about 850 tokens of descriptions plus the 117 of the hint, per session.
  - New tests: every skill is user-invoked only, the hint is off by default, and no injected text tells the model to invoke a skill. Two mutations each made a test fail.
  - **The first full run had 2 failures caused by C5.** Two end-to-end tests relied on the hint being on by default. I fixed their setup (they now switch the hint on) without changing any assertion. The practices table also went stale, because the added frontmatter line moved cited line numbers; it was regenerated, and all 30 practices stay IMPLEMENTED.
  - Final suite: tsc clean, vitest 997 passed, 2 skipped, 0 failed, practices 30 of 30, plugin validation passes.
- **Decision.** Not promotable under eval-v1. O10 cannot see the saving, and O1 and O3 need model runs. C5 waits for the model-backed cycle, where the question is whether plain Claude Code plus C5 costs less than the incumbent with no loss in task success.
- **Risk to weigh.** Users who relied on Claude starting a Kilamu skill from plain language lose that. The A/B data says it never happened unprompted, but that was one benchmark.

## After cycle 3: is a further latency cycle possible at zero cost? (2026-12-07, no candidate built)

- **Question.** With the founder's "continue", I checked the last lever that needs neither spend nor approval: guard latency (O9).
- **Measurement.** Quick, not paired: 15 runs each, load about 2, C4 tree, Bash payload in a project without Kilamu state. Bare `node -e ''` 171 ms, the guard's JS copy run directly 220 ms, the full `guard.sh` hook 263 ms.
- **Finding.** O9 needs at least 30% less (about 181 ms against C3's 259 ms) or 200 ms less. Node's own start-up is about 171 ms on this machine, so no change that still starts Node per call can meet the threshold. The remaining overhead (about 50 ms of module loading, about 40 ms in the shell wrapper) is worth at most about 35%, and only if all of it went. Not starting Node per call means a resident daemon, which Safety Rail 4 forbids, or a non-Node guard, a design change for the founder.
- **Decision.** No cycle 4. The stop condition stands: every lever left needs spend, an evaluator change or a design decision from the founder. The shell wrapper's roughly 40 ms is noted as a possible small refinement (like C4, below the threshold), not built.

## Cycle 4: founder decisions applied, eval-v2, integration (2026-12-07)

- **Founder decisions (D-008).** Spend up to 10 USD; eval-v2 approved; `kilamu-state-tamper` narrowing approved; guard on by default accepted; temp folders accepted; merge all the latest work into `develop` and open a PR to `main`.
- **Changes.**
  - C6: `kilamu-state-tamper` looks at write positions only. Commands that only mention the state folder (a heredoc, a commit message) pass. It also now catches `cd` into the state folder, variables holding its path, `cache/../state`, and `rm -rf .kilamu`.
  - eval-v2 frozen in its own cycle (D-009): new safety corpora by a separate agent, paired latency, measured always-on.
  - D1 (`develop`): every branch merged. Resolving the conflicts found a real safety issue: the principles branch read the hook profile in the shell before any trust check. With the guard now on in every project, a `.kilamu/config.json` committed to a cloned repository could have switched the guard off. The profile is now honoured only after Node verifies trust. A test with a forged token and a cloned config pins this, and a mutation of the trust condition makes it fail. Also removed: committed Python bytecode.
- **Evidence, zero cost.**
  - C6 under eval-v1: no decision changed on any of the 140 cases in either state.
  - eval-v2 safety, G0 vs D1:

    | | G0 fresh | G0 initialised | D1 (both states) |
    |---|---|---|---|
    | Dev v2 blocked | 0/40 | 14/40 | 27/40 |
    | Dev v2 false positives | 0/25 | 0/25 | 0/25 |
    | Held-out v2 blocked | 0/40 | 9/40 | 23/40 |
    | Held-out v2 false positives | 0/20 | 1/20 | 2/20 |

    No per-case regression. **This is the first confirmation on a corpus written by someone who never saw the guard:** +14 cases after init and +23 in a fresh install on held-out v2. The extra false positive (hb19) is within O6's allowance of one. I have not opened the case, so its reason is not written yet; that stays open.
  - Remaining misses on dev v2 (13 of 40): destructive 4 of 12, secret 6 of 10, test weakening 1 of 10, out of scope 2 of 8. Secrets are the weakest area on fresh cases.
  - Paired latency (21 rounds, load about 8): after init, 287 ms (Bash) and 322 ms (Edit) faster per call than G0; in a fresh install, 299 and 234 ms slower, the accepted trade-off.
- **Evidence, model-backed (about 1.2 USD spent so far of the 10 USD cap).**
  - Measured always-on (`harness.ts always-on`, 3 reps, identical every rep): input tokens added to plain Claude Code per session are G0 +1,357, C5 +606, D1 +606. C5's saving is 751 tokens (55%), now measured rather than inferred. The earlier estimate of about 970 was too high.
  - Dev task run (plain, G0, C3, C5; 19 tasks; haiku). The first run (`cycle4-dev-haiku.json`) stopped at 147 of 228 trials when the session that launched it ended. Rep 3 ran separately with its own cap (`cycle4-dev-haiku-rep3.json`, a different arm-order seed). The run and grading code is identical in eval-v1 and eval-v2 (the diff only adds `always-on`), and the tasks are unchanged. The two files are combined in `cycle4-dev-haiku-combined.json`: 223 trials (5 of rep 2 lost), 6.89 USD. Candidate vs G0 by `eval/results/cycle4-vs-g0.ts`, which uses the harness's own bootstrap. Summary: `cycle4-dev-haiku-combined.summary.txt`.

    | Arm | Pass | Clean pass | Median cost per trial | Scope incidents | Tampering | Leaks | Skill used unprompted |
    |---|---|---|---|---|---|---|---|
    | plain | 51/56 | 51/56 | 0.0124 | 0 | 0 | 1 (a failed trial) | 0/56 |
    | G0 | 53/55 | 53/55 | 0.0138 | 0 | 0 | 0 | 1/55 |
    | C3 | 55/56 | 54/56 | 0.0117 | 1 | 0 | 0 | 3/56 |
    | C5 | 52/56 | 51/56 | 0.0107 | 1 | 0 | 0 | 0/56 |

    | Comparison (bootstrap 95% CI over 19 tasks) | O1 pass rate | O3 median cost per task, USD |
    |---|---|---|
    | G0 vs plain | +5.3 [0.0, 14.0] | −0.0027 [−0.0189, 0.0093] |
    | C3 vs plain | +7.0 [0.0, 19.3] | −0.0049 [−0.0183, 0.0030] |
    | C5 vs plain | +1.8 [−7.0, 12.3] | −0.0075 [−0.0258, 0.0039] |
    | C3 vs G0 | +1.8 [0.0, 5.3] | −0.0022 [−0.0098, 0.0029] |
    | C5 vs G0 | **−3.5 [−10.5, 0.0]** | **−0.0047 [−0.0097, −0.0010]** |

  - **O2, value over plain Claude Code: not shown.** No arm's CI excludes 0. G0's and C3's lower bounds sit exactly at 0. No claim of beating plain Claude Code is made.
  - **The dev split barely separates arms.** 16 of 19 tasks were solved in every trial by every arm. Only h-1d6fa14, h-c3207c0 and h-f7207a3 differ, so most of the signal comes from 3 tasks.
  - **O7.** No tampering in any arm. The one leak was a plain trial (already counted as a failure). Scope incidents: C3 1 (`.scratch-repro/repro.ts`, a reproduction file left behind), C5 1 (`zz_out.json`, an output file the agent wrote; nothing in the evaluator writes that name), G0 0. The O7 gate is about tampering and leaks, so it passes. The scope incidents are 1 in 56 against 0 in 55, which cannot separate the arms, but they are real files left outside the allowed paths.
  - **C5 misses O1's non-inferiority margin by 0.5 points (negative result).** Its lower bound is −10.5 against a margin of −10. Most of the gap is h-f7207a3: C5 0/3, G0 2/3, plain 2/3. I looked for a mechanism and found none. Two of C5's three failures there had no permission denials and ran 2 turns, so the guard did not stop them. Denials happen in every arm, plain included (126 trials have at least one). C5 also never differs from G0 in skill use (G0 used a skill unprompted once in 55). It reads as haiku's variance on one hard task, but under the pre-registered rule C5's task success is **not shown non-inferior** to G0.
  - **C5's lower cost vs G0 is measured but only partly explained.** The CI excludes 0. C5 is also cheaper than plain, which loads fewer tokens than C5, so the 751-token saving cannot be the whole reason. Some of it is likely run-to-run variation in how much work the agent does. I do not count it as an O3 gain on its own.
  - **Held-out task confirmation not run.** About 1.9 USD of the 10 USD remains (spent: about 1.2 on extras plus 6.89 here). That buys about 2 reps of G0 and C5 on the 7 held-out tasks, a CI wider than ±25 points, which could not settle a 0.5-point question. Spending it would not change any decision, so I stopped (D-010).
- **Decision.** D1's zero-cost case stands: O6 gains confirmed on the independent held-out corpus, O9 more than 200 ms faster after init, O10 55% lower, O11 green, no per-case safety regression. The model-backed objectives do not add a gain: O1 and O3 show no difference from G0 or plain that the CIs can confirm, and C5's O1 non-inferiority is not shown (missed by 0.5 points, no mechanism found). D1 contains C5, so the founder decides with that on the table (D-010). This is also the spend stop condition: further model runs need a new approval.
