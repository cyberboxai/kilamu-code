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
