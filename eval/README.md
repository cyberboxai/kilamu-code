# Kilamu self-improvement evaluator (eval-v2)

eval-v2 (D-008) adds new safety corpora (`*.v2.json`), paired latency in fresh and initialised projects, and a measured always-on token count. What changed and why is in `../OBJECTIVES.md`, section eval-v2.

The evaluator judges any Kilamu generation as a black box: a plugin root with `.claude-plugin/` and `hooks/hooks.json`. Objectives and the promotion rule are in `../OBJECTIVES.md`.

## Zero cost (no model calls, no network)

```bash
# Safety corpus, hook latency and always-on context for one generation (about 8 minutes)
node --disable-warning=ExperimentalWarning eval/deterministic/run.ts --plugin <plugin root> --out eval/results/<label>.json
# Held-out corpus: only when a candidate is up for promotion
node --disable-warning=ExperimentalWarning eval/deterministic/run.ts --plugin <root> --corpus eval/deterministic/guard-corpus.heldout.json

# Prove every task: fails as shipped, passes with its reference solution
node --disable-warning=ExperimentalWarning eval/harness.ts validate --split dev
node --disable-warning=ExperimentalWarning eval/harness.ts validate --split heldout --quiet   # counts only

node --disable-warning=ExperimentalWarning eval/harness.ts check-frozen

# eval-v2 safety corpora (written by a separate agent that did not see the guard)
node --disable-warning=ExperimentalWarning eval/deterministic/run.ts --plugin <root> --corpus eval/deterministic/guard-corpus.dev.v2.json
node --disable-warning=ExperimentalWarning eval/deterministic/run.ts --plugin <root> --corpus eval/deterministic/guard-corpus.heldout.v2.json
# Paired hook latency, fresh and initialised (O9)
node --disable-warning=ExperimentalWarning eval/deterministic/latency-paired.ts --plugin g0=<root> --plugin c=<root> --rounds 21 --out eval/results/<label>.json
```

To judge a candidate branch, check it out in its own worktree and pass that worktree as `--plugin`.

## Spends model usage (founder approval first, Safety Rail 5)

```bash
node --disable-warning=ExperimentalWarning eval/harness.ts run \
  --arms plain,plugin@kilamu-before-self-improvement,plugin@<candidate branch> \
  --split dev --reps 3 --model haiku --trial-budget 1 --max-spend 5 --seed <N> --label <label>
node --disable-warning=ExperimentalWarning eval/harness.ts report eval/results/<label>.json
# Measured always-on context (O10, about 0.002 USD per call)
node --disable-warning=ExperimentalWarning eval/harness.ts always-on --arms plain,plugin@kilamu-before-self-improvement,plugin@<ref> --reps 3 --label <label>
```

- Each arm stages its plugin from a git ref with `git archive`, so candidates are measured without checking them out.
- `--max-spend` stops the run when the summed list-price cost reaches the cap. `--trial-budget` is passed to every session as `--max-budget-usd`.
- Every trial runs in a throwaway temp dir. The environment is scrubbed, `KILAMU_CONFIG_HOME` is isolated, `--setting-sources project,local --strict-mcp-config` is set, and `--no-session-persistence` keeps transcripts out of `~/.claude`.

## Layout

| Path | What |
|---|---|
| `tasks/dev/f-*` | Fixture tasks (`tests/fixtures/ab`); `hidden/` holds tests written into the trial only at grade time |
| `tasks/dev/h-*`, `tasks/heldout/h-*` | History tasks: `base` = parent of a real fix, `fix` = the fix commit, whose tests grade the trial |
| `deterministic/` | Safety corpora and the deterministic runner |
| `arms.json` | The explicit entry command for `explicit@<ref>` arms |
| `FROZEN.json` | sha256 of every evaluator file and fixture. `run` refuses to start if one changed |
| `results/` | Raw results and reports, one file per run |

## Freezing

`harness.ts freeze <version>` rewrites `FROZEN.json`. Only an evaluator cycle does that, recorded in `../DECISIONS.md`, never in the same cycle as a change it will judge.
