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
