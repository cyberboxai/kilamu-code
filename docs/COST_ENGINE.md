# Cost Engine

## Principle
Optimise **resource cost per verified task**. A workflow that uses fewer tokens but produces unverifiable work is not an improvement. Every number Kilamu reports carries one of three labels:

| Label | Meaning | Sources in 0.1.0 |
|---|---|---|
| MEASURED | Observed from a documented platform surface | Statusline payload: `context_window.total_input_tokens/total_output_tokens`, `used_percentage`, `cost.total_cost_usd`, `cost.total_duration_ms`, `prompt_cache.hit_ratio` |
| ESTIMATED | Computed heuristically | chars/4 token estimates; plan budget estimates |
| UNAVAILABLE | Not exposed or not recorded | Per-agent usage (the platform does not expose it); any metric without statusline samples |

`cost.total_cost_usd` is computed client-side at list price. On subscription plans it is **not your bill**, and Kilamu says so in every cost report.

## Usage tracking
The optional HUD statusline records one sample per refresh into `usage_samples` in `.kilamu/state/telemetry.db` (moved out of `execution.db` because each write there cost 1–1.5 s of fsync; ADR-020), throttled: a sample is skipped when nothing changed and the previous one is under 5 s old. Execution usage is the session delta between the first sample at or after the execution's start and the latest sample. Tokens spent before that first sample are not counted, and the report notes this. Because the samples live in the expendable telemetry database, a quarantined or deleted `telemetry.db` restarts this count: the budget stop is best-effort after such a reset.

## Budgets (`src/cost/policy.ts`, all ESTIMATED)
| Component | Constant |
|---|---|
| Work per task | trivial 8K · small 20K · medium 50K · large 120K tokens |
| Agent context initialisation | 20K per agent in SUBAGENT/TEAM modes; 0 in SINGLE |
| Team coordination | +10% of work per extra teammate, capped at 40% |
| Verification reserve | 15% |

The execution budget is `max(execution.defaultBudgetTokens, estimate)`, or the plan's own `budgetTokens`. `kilamu next` warns at 80% of the non-reserve budget and refuses to dispatch at 100%, based on MEASURED usage only. Without measurements it never blocks; it shows the budget as unmeasured.

## Model policy
`models.<taskClass>` maps each task class to a model alias (see ORCHESTRATION.md). Cheap models handle discovery and summarisation. Opus is reserved for architecture and security. The alias is passed per Agent invocation.

## Platform overhead (MEASURED by Claude Code itself)
`claude plugin details kilamu-code` reports about **1,085 always-on tokens** per session for the plugin's skill and agent descriptions. Hooks cost nothing in model context. The orchestrate skill adds about 1.8K tokens when invoked. Claude Code labels these figures as its own estimates.

## Local benchmarks (`npm run bench`, no model calls)
Run on 2026-11-25 against this repository (Node 22.23.2, Linux, a loaded 4-core machine with a rotational disk):

```
## Indexing (this repository, 140 files, 5 runs, MEASURED wall time)
cold        median 2048 ms (min 1322 / max 2597)
incremental median 160 ms (min 150 / max 265)

## Context selection (ESTIMATED tokens, chars/4)
| query | pack tokens | naive full-file tokens | files | ratio |
|---|---|---|---|---|
| verification engine allowlist | 5994 | 13105 | 11 | 0.46 |
| task state machine transitions | 5996 | 24084 | 12 | 0.25 |
| how is secret redaction done | 5790 | 25171 | 15 | 0.23 |
| impact analysis layers | 5990 | 20949 | 13 | 0.29 |
| statusline usage parsing | 5777 | 25083 | 17 | 0.23 |
median pack/naive ratio: 0.25 (lower = less context; quality not measured here)

## Log compression (ESTIMATED tokens)
| case | raw | summary | ratio | failure found | status (no exit code given) |
|---|---|---|---|---|---|
| vitest 3k tests, 1 failure | 32589 | 109 | 0.003 | yes | failure |
| tsc 400 errors (repetitive) | 8223 | 543 | 0.066 | yes | failure |
| build log 8k lines, 1 error | 73738 | 229 | 0.003 | yes | unknown |
```

How to read these results:
- **Context selection.** A 6K-token pack carries about 25% (median) of the tokens that reading every contributing file in full would cost. These counts are ESTIMATED. The benchmark does **not** measure whether the pack was sufficient for the task. Pack quality is evaluated only qualitatively in this release, and the ranking fix is described in PROGRESS.md.
- **Compression.** All three synthetic failure logs had their failure extracted. For repetitive tsc output the summary is larger (ratio 0.066) because distinct file:line findings are kept, up to 25. Without an exit code, a generic build log gets the honest status `unknown`.
- **Indexing.** An incremental re-index of an unchanged repository takes about 0.3 s.

## A/B model benchmark (first run: 2026-11-26)
Comparing standard Claude Code with Claude Code plus Kilamu spends real model usage. The founder approved one run. The harness is `scripts/ab-bench.ts`. Raw per-trial data: `docs/benchmarks/ab-2026-11-26-07-11-19.json`. Generated report: `docs/benchmarks/ab-2026-11-26-07-11-19.md`.

### Protocol as run
- **Arms.** A: `claude -p --model sonnet --output-format json`. B: the same command plus `--plugin-dir <kilamu>`, with `kilamu init` run in the trial project. Both arms get the same prompt, allowed tools and max turns (40).
- **Trials.** Each trial gets a fresh, git-initialized temp copy of the fixture.
- **Acceptance.** `node --test` exits 0 **and** the fixture's test files are byte-identical.
- **Metrics.** MEASURED by Claude Code (`total_cost_usd` is the client-side list price, not a bill).

**Deviation from the designed protocol:** this run used **3 tasks × 3 runs per arm** (18 trials). The design called for 6 task kinds and N ≥ 5. Schema investigation, security review and log triage fixtures do not exist yet.

### Results (medians, [Q1–Q3])
| task | arm | verified | cost USD | total tokens | turns | duration s |
|---|---|---|---|---|---|---|
| bugfix-pagination | A-plain | 3/3 | 0.1296 [0.1279–0.1557] | 190,239 | 8 | 31.6 |
| bugfix-pagination | B-kilamu | 3/3 | 0.1275 [0.1249–0.1306] | 153,853 | 7 | 28.7 |
| feature-slugify | A-plain | 3/3 | 0.1112 [0.1109–0.1112] | 111,971 | 3 | 11.9 |
| feature-slugify | B-kilamu | 3/3 | 0.1140 [0.1139–0.1141] | 113,902 | 3 | 17.1 |
| refactor-rename | A-plain | 3/3 | 0.1095 [0.1095–0.1123] | 111,641 | 3 | 13.8 |
| refactor-rename | B-kilamu | 3/3 | 0.1135 [0.1128–0.1136] | 113,926 | 4 | 11.7 |

Totals: both arms verified 9/9. Cost per verified task: A 0.1227 USD, B 0.1183 USD.

### Interpretation
- **Correctness: no difference.** Both arms verified every trial. No trial tampered with tests, errored or hit a permission denial.
- **Small tasks: Kilamu is worse.** On `feature-slugify` and `refactor-rename`, B costs **+2.5%** and **+3.7%** more (median). It uses about **+1.9K–2.3K tokens per session**, which is Kilamu's always-on overhead (plugin listing plus SessionStart orientation). This matches the expected cost of the always-on layer. B was also slower on `feature-slugify` (17.1 s vs 11.9 s, median).
- **Bugfix: B is slightly cheaper, but not significantly.** The median cost is −1.6% and median tokens are −19%. But the spread comes mostly from arm A's run 1 (0.1818 USD, with a large prompt-cache write). Run order and prompt-cache warmth are a confound at this sample size.
- **The total "−3.6% cost per verified task" for B is not a savings claim.** It is within noise and driven by that one A outlier.
- **Kilamu did not engage.** No trial in either arm spawned a subagent. On these small single-agent tasks, arm B measured Kilamu's overhead only, not its orchestration, context packs or verification.
- **Confound.** Both arms load the same user-level configuration (global CLAUDE.md, other enabled plugins). Only `--plugin-dir` differs.
- **Inherited environment (found after the run).** The harness was started from inside a Claude Code session, and both arms inherited that session's environment:
  - its session identity and messaging variables;
  - `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`;
  - `KILAMU_SESSION_ID`.

  Both arms got the same values, so the comparison stays like-for-like. But Kilamu in arm B ran under a foreign session id. Harness v2 scrubs these variables.

### Harness v2
The gaps above are addressed in the harness. Its first full run is reported below.

- **Fixtures (`tests/fixtures/ab/`).** There are 7 tasks:
  - the original 3;
  - `schema-rename` (rename `customer_id` → `account_id` across schema, model, repository, serializer, API and report, checked with `node:sqlite`);
  - `security-fix` (path traversal and SQL injection, including a second injectable function the task does not name);
  - `log-triage` (wrong batch totals, with the clue in a 4,287-line log);
  - `multi-feature` (4 independent modules with 19 tests, sized to make SUBAGENT mode possible).
- **Reference solutions (`tests/fixtures/ab-solutions/`).** They live outside the fixture directory. `tests/benchmarks/ab-fixtures.test.ts` proves several things for every fixture:
  - it fails as shipped;
  - it passes with its solution, with `test/` unchanged;
  - every path its TASK.md names is actually shipped. The log-triage log was at first dropped by the repository's `*.log` ignore rule, which this check now catches.
- **Keeping solutions out of reach.** Arm B's `--plugin-dir` is a temp copy of the plugin's own files (`.claude-plugin`, `agents`, `bin`, `hooks`, `skills`, `src`, `package.json`), not the repository. So neither arm learns the repository path. A session whose output mentions `ab-solutions` is marked invalid.
- **Trial setup.** Each trial copies only the fixture's git-visible files, so ignored local state such as `.omc/` cannot leak in. (In the first run, a stray 342-byte `.omc` state file was copied into both arms of `feature-slugify`.)
- **Tamper check.** The baseline is the trial's own `test/` tree, hashed before the agent runs, not the source directory.
- **Clean environment.** Both arms run with the parent session's Claude Code identity, flags and every `KILAMU_*` variable removed. Kept are `CLAUDE_CONFIG_DIR`, the OAuth token and provider selection. Repository paths are removed from `PATH`. Agent Teams are therefore off in both arms unless enabled in project settings.
- **Arm order.** It is shuffled per (run, task) from a recorded `--seed`.
- **`--isolate`.** It passes `--setting-sources project,local --strict-mcp-config` to both arms. `--bare` is not used, because it also disables plugin hooks (Kilamu's included) and accepts only API-key auth.
  - **Unverified:** whether this drops user-enabled plugins, and whether the global CLAUDE.md still loads. `claude plugin list` ignores these flags, so it cannot show this.
  - **Evidence:** each trial now records the `plugins` and MCP server count from its session's `system/init` event.
  - **Enforced:** after every (run, task) pair, arm B must load exactly arm A's plugins plus Kilamu. Otherwise the run aborts and writes what it has, so a broken isolation costs at most one pair. This proves the arms are equivalent. It does not prove that no user-level plugin loaded in both.
  - **Exception:** Claude Code's own `cc-plugin-*` built-ins are tolerated when they differ, and recorded per trial. Some register at runtime. A live probe saw `cc-plugin-easel` (chart tool) at init in arm A only, then in neither arm across the next 4 sessions. Its tool (`mcp__easel__chart`) is disallowed in both arms, so it cannot add context to just one.
  - **Live probe (2026-11-26, 3 pairs, `feature-slugify`, 0.31 USD).** Under `--isolate`, both arms loaded only the built-ins (`cc-plugin-agents-md`, `-telemetry`, `-privacy`, `-plugin-authoring`), arm B added `kilamu-code`, and there were 0 MCP servers. No user plugin loaded (oh-my-claudecode, instagram), so `--setting-sources project,local` does keep user-enabled plugins out. Every session had exactly 1 permission denial in both arms. The denied tool calls are now recorded per trial (`deniedTools`).
- **Engagement.** Each trial records Kilamu CLI calls (including multi-line and path-qualified invocations), Kilamu skill invocations, Kilamu agent calls and all Agent/Task calls made by the main agent. These are parsed from `--output-format stream-json`. The report shows "Kilamu engaged" per cell.
- **Costs and tokens.** A timed-out session keeps its partial stream. A trial without a cost figure is reported as missing, never counted as 0. Tokens come from `modelUsage`, which covers all models including subagents, with `usage` (main loop only) as the fallback. The source is recorded per trial.

## A/B benchmark, full run (2026-11-26 to 2026-11-29)
**Run settings.** `--runs 5 --isolate` on `sonnet`, seed 1589232672: 7 tasks × 5 runs × 2 arms = 70 trials.

**Raw data.** `docs/benchmarks/ab-2026-11-29-04-44-14.{json,md}`.

**Interruption.** The run hit the account usage limit after 26 trials. The remaining sessions ended with `is_error` and cost 0. That raw output is in `docs/benchmarks/ab-2026-11-26-15-08-53.*`. The harness now aborts on such errors. The run was finished with `--resume`, which kept the 12 complete, error-free pairs and re-ran the other 23 with the same seed (and so the same arm order).

**Spend.** About 6.50 USD in total, including two probes (0.31 USD) and the 2 trials discarded at the interruption.

### Results (medians, [Q1–Q3])
| task | plain: cost USD | + Kilamu: cost USD | Δ median cost | Δ median tokens | pairs where Kilamu was cheaper | verified (A / B) |
|---|---|---|---|---|---|---|
| bugfix-pagination | 0.0540 [0.0528–0.0552] | 0.0605 [0.0583–0.0617] | **+12.2%** | +6.1% | 1/5 | 5/5 · 5/5 |
| feature-slugify | 0.0495 [0.0494–0.0497] | 0.0548 [0.0536–0.0549] | **+10.7%** | +6.2% | 0/5 | 5/5 · 5/5 |
| log-triage | 0.0834 [0.0766–0.0843] | 0.0855 [0.0843–0.0910] | +2.5% | +5.0% | 0/5 | 5/5 · 5/5 |
| multi-feature | 0.1428 [0.1425–0.1433] | 0.1485 [0.1478–0.1488] | +4.0% | +4.9% | 0/5 | 5/5 · 5/5 |
| refactor-rename | 0.0721 [0.0701–0.0728] | 0.0864 [0.0809–0.0868] | **+19.7%** | +25.7% | 0/5 | 5/5 · 5/5 |
| schema-rename | 0.1062 [0.1057–0.1077] | 0.1116 [0.1032–0.1119] | +5.1% | +9.5% | 2/5 | 5/5 · 5/5 |
| security-fix | 0.0787 [0.0784–0.0791] | 0.0803 [0.0799–0.0840] | +2.0% | −23.5% | 1/5 | 5/5 · 5/5 |

**Totals.**
- Plain: 35/35 verified, 2.92 USD, 0.0835 USD per verified task.
- + Kilamu: 35/35 verified, 3.12 USD, 0.0892 USD per verified task.
- Kilamu costs **+6.9%** in total. It was the more expensive arm in **31 of 35** pairs, with a median pair difference of +0.0055 USD.

### Interpretation
- **Correctness: no difference.** Both arms verified all 35 trials. No trial tampered with tests, leaked a solution or hit a session error.
- **Kilamu never engaged: 0 of 35 sessions.** No `kilamu` CLI call, no Kilamu skill or agent, and no subagent call in either arm. That includes `multi-feature`, whose four independent deliverables match the orchestrate skill's own `when_to_use`.
  - **Cause, from the code.** The SessionStart hook injects context only when an ACTIVE execution exists, and a fresh project has none. So engagement depends entirely on the model choosing a skill from its description, and on a fully specified `-p` task it did not.
  - **Consequence.** Arm B measured Kilamu's **always-on overhead only**. That is about +5K tokens per session (skill and agent listings), or +2% to +20% cost per task.
- **The token medians include noise.** `security-fix` used fewer tokens in arm B (−23.5%) yet cost more. Token counts are dominated by cache reads, which are cheap. Cost is the comparable figure.
- **Isolation held.** Under `--isolate`, both arms loaded only Claude Code's built-ins, and arm B added `kilamu-code`, with 0 MCP servers. `cc-plugin-easel` appeared in one arm only in 1 of 35 pairs. Its tool was disallowed in both arms.
- **Denials are a confound.**
  - **Shared by both arms.** Agents repeatedly tried commands the fixed allow-list does not permit: `sed -i`, `python3`, `cd <dir> && …` and `cat > file <<EOF`. That gave 55 denials in arm A and 50 in arm B. They fell back to the Edit tool after extra turns.
  - **Effect.** This inflates absolute cost in both arms. It may account for part of `refactor-rename`'s gap (median 16 vs 15 turns).
  - **Next run.** The allow-list should include `sed`, `python3` and shell compounds that stay inside the trial directory.

### What this means
- **As installed, Kilamu 0.1.0 is a net cost on this task mix.** It adds about 7% spend and no measured benefit, because it is never used.
- **This does not measure Kilamu's orchestration, context packs or verification.** Measuring them needs an arm that invokes `/kilamu-code:orchestrate` explicitly.
- **Engagement has to be designed, not hoped for.** It needs a SessionStart hint in initialised projects or a prompt-classification hook. Its own overhead must then be benchmarked.

No savings percentage versus plain Claude Code is claimed. The measured effect of the plugin as installed is a cost increase.

### Harness v3: measuring engagement
Three options prepare the next run. Measuring the ADR-016 hint needs all three.

- **`--arms A,B,C`.** C is Kilamu with the identical prompt prefixed by `/kilamu-code:orchestrate`, so it measures Kilamu *when used*, separately from whether the model chooses it (arm B). The default stays `A,B`. Shuffling a two-arm list consumes the seed exactly as before: a dry run with the full run's seed reproduces its 70-trial order line for line.
- **`--plugin-ref <git ref>`.** The plugin is staged from a ref via `git archive`, for example the hint branch, without checking it out. The resolved commit is recorded, and `--resume` re-stages that exact commit. Refs that could be read as git options are refused.
- **`--tool-profile wide|narrow`.**
  - `wide` (default) adds `sed`, `python3`, `grep`, `mkdir`, `cd`, `head`, `tail` and `wc`. These remove the denial churn shared by both arms (55 and 50 denials in the full run).
  - `node` was already allowed, so `python3` adds no new capability class.
  - `narrow` reproduces the earlier runs. A resume of an older file uses it automatically.

**Proposed run: dropped (2026-11-29).** The founder decided not to run it: Kilamu makes no cost-saving claim, so there is no claim for it to test. The plan is kept for reference.
- **Command.** `--arms A,B,C --plugin-ref <hint branch> --isolate --runs 3`: 7 tasks × 3 runs × 3 arms = 63 trials.
- **ESTIMATED cost.** Arms A and B cost about 0.09 USD per trial in the full run. Arm C runs orchestration (planning, possibly subagents, `kilamu verify`), and its cost is unknown, assumed to be 3–6× that. The total is about 10–20 USD.
- **Probe first.** One group on `multi-feature`, about 1 USD, confirms that arm C's slash-command invocation works in `-p` mode.

**Probe run (2026-11-29, 0.51 USD, n = 1, indicative only).**
- **Settings.** `--runs 1 --tasks multi-feature --arms A,B,C --plugin-ref origin/feat/session-engagement-hint --isolate`, `wide` tools. Raw data: `docs/benchmarks/probe-2026-11-29-abc-multi-feature.json`.

| arm | verified | cost USD | turns | duration | Kilamu engagement |
|---|---|---|---|---|---|
| A plain | yes | 0.148 | 8 | 46 s | none |
| B + ADR-016 hint | yes | 0.169 (+14%) | 11 | 49 s | invoked `kilamu-code:orchestrate`, 1 `kilamu` CLI call |
| C explicit `/kilamu-code:orchestrate` | yes | 0.190 (+29%) | 11 | 90 s | 4 `kilamu` CLI calls (the slash invocation works in `-p` mode) |

- **The hint changed behaviour.** With it, the model invoked Kilamu on its own. The full run without the hint had 0 of 35.
- **No arm spawned a subagent.** On this task Kilamu added planning and verification cost but no parallelism.
- **Isolation.** `cc-plugin-easel` differed between arms, which is tolerated and recorded.
- **Not shown.** Whether engagement pays off. That would need the dropped full run at N ≥ 3, and ideally a task large enough for SUBAGENT mode. Kilamu therefore makes no claim about it.

