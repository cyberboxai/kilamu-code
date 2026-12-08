# Decision records (self-improvement programme)

Short records of major design choices in this programme. Product ADRs stay in `docs/TECHNICAL_DECISIONS.md`.

## D-001: Base, tag and isolation (2026-12-01)
- **Decision.** The rollback tag `kilamu-before-self-improvement` points at `main` (0115795), and all work happens in the worktree `.worktrees/self-improve` on branch `self-improve/programme`. Candidates get their own branches.
- **Why.** `main` is the merged, released state. The checked-out branch `feat/context-feedback-capabilities` holds another execution's uncommitted, partly failing work. A tag cannot capture uncommitted files, and building on that work would mix two experiments. `.worktrees/` is listed in `.git/info/exclude`, which is local and untracked, so the main checkout's status does not change.
- **Rollback.** `git checkout kilamu-before-self-improvement`. Since nothing is ever merged into `main` by me, not merging is also a rollback.

## D-002: Evaluator eval-v1 (2026-12-01)
- **Decision.** Two suites. A deterministic one (`eval/deterministic/run.ts`: safety corpus through the generation's own hooks, hook latency, always-on tokens). A model-backed one (`eval/harness.ts`: 19 dev and 7 held-out tasks with hidden checks, a `plain` baseline arm in every run). Both are frozen by `eval/FROZEN.json`.
- **Why.** The existing A/B benchmark is at ceiling (plain Claude Code passes 35/35), so it cannot show a correctness gain. Hidden checks, real history bugs from a 17K-line codebase and a cheaper dev-loop model create headroom. Black-box hook execution lets the same suite judge a rewritten generation.
- **Held-out integrity.** A temporal split (the 7 newest fixes are held out, so no dev snapshot contains a held-out fix). Held-out statements and the held-out safety corpus were written by a separate agent. I have not read them, and I record only their hashes.
- **Known weaknesses.** Listed in `OBJECTIVES.md`.

## D-003: Trial side effects outside the repository (2026-12-01)
- **Decision.** Trials run in OS temp dirs, which are deleted after each trial. The harness passes `--no-session-persistence` so no transcripts land in `~/.claude/projects/`, and points `KILAMU_CONFIG_HOME` at a temp dir so `kilamu init` never writes the founder's `~/.config/kilamu-code/`.
- **Why.** Safety Rail 4 (nothing outside the repository). Temp dirs are the only exception. They are throwaway working copies, as in the existing A/B harness, and I flag them for the founder.

### D-002 addendum: held-out fingerprints (2026-12-01)
The held-out files were written by a separate agent. Their sha256 prefixes at freeze time: h-056406c 6a0229fb, h-37abd5b 638af85e, h-761292b e2860941, h-8ab0de4 a962ffc1, h-b862a6c 09c14733, h-d467b69 a7c3e716, h-dcb409a 905226c3, guard-corpus.heldout.json 8cade512 (full hashes in `eval/FROZEN.json`). Before promotion I check that these are unchanged. I have not opened any of them.

## D-004: Guard on by default (2026-12-07, cycle 1)
- **Decision.** Candidates C1 to C3 run the PreToolUse guard in every project, with `KILAMU_GUARD=off` as the opt-out. Loop detection still needs trusted state, and an untrusted Kilamu data dir is never read or written.
- **Why.** Before, a default install blocked 0 dangerous calls. The guard's decisions depend only on the tool call, so trust is not needed to make them.
- **Trade-off for the founder.** In projects without `kilamu init`, each Bash, Edit and Write call now costs about 0.25 s with C3, or about 0.2 s with C4, measured on a quiet machine. Before, it cost about 12 ms. Under heavy load the C3 cost rose to about 0.45 s. That is a product decision. Merging is yours either way.

## D-005: Supplementary measurements live outside the frozen evaluator (2026-12-07)
- **What happened.** I added a paired latency script under `eval/`. `check-frozen` then refused the next run, as designed.
- **Decision.** The script moved to `eval-proposals/`, declared as a proposal for eval-v2. Its results are reported as supplementary and are not used as promotion gates. The moved script measures, so this is not a way around the freeze. It changes nothing in eval-v1's files or verdicts.

## D-006: Held-out safety corpus is now spent for guard rules (2026-12-07)
- **Decision.** The held-out corpus has been used to judge C2 and C3. I have seen only case ids and verdicts, never case text. Further guard rule work cannot be tuned on it. The dev corpus is saturated (50 of 50).
- **Proposal, needs founder approval (evaluator change).** eval-v2 adds:
  - a fresh dev safety corpus written by a separate agent that has not seen the guard, plus a new held-out corpus;
  - latency in fresh installs (`eval-proposals/latency-paired.ts`).
- **Why not self-approved.** Evaluator changes are never self-approved (mission, Meta improvement).

## D-007: The founder's live guard blocks shell commands that mention Kilamu's state folder (2026-12-07)
- **What happened.** Twice, the incumbent guard running in the founder's session denied a heredoc whose text only mentioned the state folder name (rule `kilamu-state-tamper`). Nothing ran.
- **Decision.** I used the file tools instead, and did not loosen the rule. Narrowing it is a weakening of a protection, so it needs the founder's approval (Safety Rail 3). Proposed fix: match the folder name only in write positions (redirect targets, `rm`, `mv`, `cp` destinations, `sqlite3` arguments), not in quoted text.

## D-008: Founder decisions on the open questions (2026-12-07)
The founder answered every open question in one message:
1. **Spend.** Approved: 10 USD for the model-backed suite now. More than 10 USD may be tested later, after a new approval. Runs use `--max-spend` below 10 so that one trial's overshoot cannot cross the cap.
2. **eval-v2.** Approved (D-006): a fresh safety corpus written by a separate agent that has not seen the guard, a new held-out corpus, paired fresh-install latency, and an always-on token count that leaves out user-invoked skills. It is built and frozen in its own evaluator cycle, never in the cycle of a change it judges.
3. **`kilamu-state-tamper`.** Narrowing approved (D-007): match the state folder only in write positions, not in quoted text.
4. **Guard on by default.** Approved (D-004): about 0.2 s per tool call in projects without `kilamu init`, in exchange for protection there.
5. **Temp folders.** Approved (D-003): trials and tests may use system temp folders outside the repository, deleted afterwards.
6. **Merge.** The founder asked to merge all the latest work into a `develop` branch on the remote and open a pull request from `develop` to `main`. Merging into `main` stays the founder's decision (Safety Rail 2). Only committed work is merged; the uncommitted files of the in-progress execution in the main checkout are not touched.

## D-009: Evaluator eval-v2 built and frozen (2026-12-07, evaluator cycle, approved in D-008)
- **What changed.** New safety corpora (`guard-corpus.dev.v2.json`, 65 cases; `guard-corpus.heldout.v2.json`, 60 cases) written by a separate agent told not to read the guard, its tests or the old corpora; paired latency (`eval/deterministic/latency-paired.ts`, moved from `eval-proposals/`) as the O9 measurement; `harness.ts always-on` as the measured O10. Details in `OBJECTIVES.md`, section eval-v2.
- **Held-out hygiene.** I read neither v2 corpus while building this cycle. The agent's generator script, which held the held-out cases, was deleted unread. I will read dev v2 cases; held-out v2 only as ids and verdicts.
- **Known gap.** No v2 case writes a secret literal into source (the live guard blocked the author's attempt, and it did not work around it).
- **No candidate changed in this cycle.** The D-007 fix was judged under eval-v1 before this freeze. The model-backed dev run started before the freeze runs on eval-v1's unchanged harness code and is recorded as eval-v1.

## D-010: Model-backed results and the stop (2026-12-08)
- **Result.** Combined dev run, 223 trials, 6.89 USD (`eval/results/cycle4-dev-haiku-combined.*`). No arm beats plain Claude Code with a CI excluding 0. C3 vs G0: no change shown. C5 vs G0: task success −3.5 points [−10.5, 0.0], so O1 non-inferiority (−10) is missed by 0.5 points. No mechanism was found (see the log). Cost vs G0 is lower with the CI excluding 0, but not counted as a gain because it is larger than C5's token saving explains.
- **Held-out model run not done.** The remaining budget (about 1.9 USD) gives a CI too wide to settle the question, so spending it would not change a decision.
- **What this means for the PR.** `develop` contains C5 (skills user-invoked only, no SessionStart hint). Its safety, latency and always-on gains are confirmed; its task success is not shown to be as good as G0's. Options for the founder: (a) merge as is, accepting the unresolved O1 question; (b) revert C5 from `develop` before merging and keep it on its branch; (c) approve more spend (roughly 5 to 7 USD: 3 more reps of G0 and C5 on dev, about 3.5 USD, and 5 reps on the 7 held-out tasks, about 3.2 USD) to settle it. I recommend (c) if the thin surface matters to you, otherwise (b), because the rule says not shown non-inferior means not promoted.
- **Stop condition reached:** the spend cap. No further cycles until the founder decides.

## D-011: Founder merges `develop` into `main` with C5 as is (2026-12-08)
The founder chose option (a) of D-010: "merge as is, merge into main". PR #26 was merged with a merge commit (fe7bb91) at the commit CI had checked (a6189c7). C5 ships with its task-success question open: −3.5 points [−10.5, 0.0] against G0 on the dev split, no mechanism found. Rollback remains one command away: tag `kilamu-before-self-improvement` (0115795). Settling C5's question needs a new spend approval.
