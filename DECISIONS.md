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
