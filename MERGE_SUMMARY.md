# Merge summary: `self-improve/c3-guard-fast-start`

Prepared by the self-improvement programme for the founder. Nothing has been merged. Merging is your decision (Safety Rail 2). Full evidence: `SELF_IMPROVEMENT_LOG.md` (cycle 1) and `LINEAGE.md` on branch `self-improve/programme`.

## What it contains

The branch starts from `self-improve/programme`, so it also carries two programme commits on top of `main` 0115795: 881efcb (the evaluator in `eval/`) and f8df97e (`SELF_ASSESSMENT.md`, `OBJECTIVES.md` and the other programme docs). To take only the product change, cherry-pick the three commits below onto `main` instead of merging the branch.

| Commit | Change |
|---|---|
| fb62c91 | The PreToolUse guard runs in every project, not only after `kilamu init`. Loop detection still needs trusted state. `KILAMU_GUARD=off` turns it off |
| 11e7f64 | The guard covers more: prefix wrappers, `sh -c` and `eval`, `find -delete`, pathspec checkouts, secret readers, shell deletion of tests, looser assertions, test and CI config, writes outside the project, persistence, global installs. Only adds ask or deny |
| d864163 | The hook runs a type-stripped JS copy of the guard (`hooks/guard-js/`, `npm run build:guard`), checked against `src/` by a test, with the TypeScript entry as fallback |

## Evidence (frozen evaluator eval-v1, zero cost)

- Held-out safety corpus, written by a separate agent: 21 of 42 dangerous calls blocked, against 12 of 42 for `main` after `kilamu init` and 0 of 42 for `main` in a fresh install. False positives 1 of 18, the same case `main` already blocks after init.
- No dangerous case that `main` blocks is let through, on the dev or held-out corpus.
- Guard time per call after init: Bash 259 ms, Edit 268 ms, against 574 and 637 ms on `main`.
- typecheck clean, vitest 994 passed and 2 skipped, `claude plugin validate .` passes.

## What to weigh before merging

- **Latency in projects without `kilamu init`.** `main`'s guard costs about 20 ms per Bash, Edit or Write call there, because it does nothing. This branch costs about 0.2 to 0.45 s per call, in exchange for protection that was absent before.
- **The dev gain overstated the held-out gain.** The destructive and secret rules gained nothing on the held-out corpus.
- **Not measured:** behaviour in real model sessions (objective O7). That needs the paid model-backed suite.
- **Generated files.** After changing any guard source, run `npm run build:guard`. The suite fails if you forget.
- **Possible conflicts:** with the uncommitted work in the main checkout (`hooks/hooks.json`), and with `feat/omc-ecc-adoption` and `feat/omc-ecc-principles`, which also edit hooks.

## Rollback

Do not merge, or revert the three commits. The tag `kilamu-before-self-improvement` marks the state before the programme.
