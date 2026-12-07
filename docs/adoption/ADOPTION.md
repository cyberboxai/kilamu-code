# Adoption matrix: OMC and ECC principles in Kilamu Code

Decisions: ADOPT (new capability), ADAPT (the idea, changed to fit Kilamu or the constraints), SKIP,
ALREADY HAS. Status per row is updated as each commit lands. Every new switch is off by default: it lives in
`.kilamu/config.json` (`features.<flag>`, default `false`; `hooks.profile`, default `full`, which is the
behaviour before this work). Scripts are Python 3.11 standard library, reachable through `bin/` shims.

This wave builds 8 items (the brief's limit). Build order: 1, 7, 8, 9, 10, 3, 11, 4.

| # | Principle | Source | Kilamu status | Decision | Target module | Zero cost test | Reason | Build status |
|---|---|---|---|---|---|---|---|---|
| 1 | Verify until evidence, capped | OMC ralph | PARTIAL | ADAPT | `scripts/evidence_gate.py`, `bin/kilamu-evidence`, flag `evidence_gate` | `tests/python/test_evidence_gate.py` | The engine gate covers plan tasks in SQLite; a file ledger adds per criterion command, exit code, timestamp and log path, a cap on runs, and "done" read only from the ledger | done, 11 tests, 8/8 mutations caught |
| 2 | Goal artifacts without a loop | OMC ultragoal | PARTIAL | ADAPT, inside item 1 | same module (`goal.json`, `ledger.jsonl` under `.kilamu/state/goals/<id>/`) | same test file | The ledger directory is the goal artifact; no loop is started | done with item 1 |
| 6 | Staged pipeline with capped fix loop | OMC team | ALREADY HAS | ALREADY HAS | `skills/orchestrate/SKILL.md`, `src/execution/store.ts` | existing `tests/practices/verification.test.ts`, `failure.test.ts` | Plan, execute, verify and capped retries exist; item 1 reuses the cap idea for the ledger | n/a |
| 7 | Fresh-context review | ECC | PARTIAL | ADOPT | `scripts/review_bundle.py`, `bin/kilamu-review`, flag `fresh_review` | `tests/python/test_review_bundle.py` | Deterministic bundle of diff, criteria and changed files only; verdict validator rejects an author approving its own work; read only reviewer roles checked | done, 14 tests, 10/10 mutations caught after one test was strengthened |
| 8 | Opt-in hooks with profiles | ECC | PARTIAL | ADAPT | `hooks/profile.sh`, `src/cli/hook-gate.ts`, `scripts/kilamu_common.py`, config `hooks.profile` | `tests/python/test_hook_profiles.py`, `tests/unit/core/config-features.test.ts` | Kilamu hooks already do nothing until `kilamu init`; profiles `none`, `minimal`, `core`, `full` add the choice. Default `full` keeps current behaviour | done, 5 tests (shell, TS and Python tables agree), 8/8 mutations caught; the guard now asks before a hook profile change |
| 9 | Install ownership manifest | ECC | MISSING | ADOPT | `scripts/install_manifest.py`, `bin/kilamu-own`, flag `install_manifest` | `tests/python/test_install_manifest.py` | Manifest with sha256 of every file Kilamu writes; doctor reports drift; uninstall removes only unchanged manifest files unless forced | done, 14 tests, 10/10 mutations caught (a redundant symlink branch was removed after it survived) |
| 14 | Duplicate install detection | ECC | MISSING | ADOPT, inside item 9 | same module (`doctor`) | same test file | Reports Kilamu hooks or skills registered a second time in project `.claude/` settings, skills or agents | done with item 9 |
| 10 | Configuration security scan | ECC (AgentShield idea) | MISSING | ADAPT | `scripts/config_scan.py`, `bin/kilamu-scan`, flag `config_scan` | `tests/python/test_config_scan.py` | Local stdlib scan instead of the external AgentShield; severities; exit code non-zero only at the configured threshold | done, 11 tests, 14/14 mutations caught after one test was fixed; Kilamu's own files scan with 0 findings |
| 3 | Pre-flight danger scan | OMC lookout | PARTIAL | ADAPT | `scripts/preflight.py`, `hooks/preflight.sh`, flag `preflight` | `tests/python/test_preflight.py` | Scans plan commands and briefings, and planned Bash commands through a PreToolUse hook; advisory by default | done, 14 tests, 12/12 mutations caught after a direct entry point test was added; two false positives found by the benign twins and fixed in the rules |
| 11 | Session save and resume | ECC | PARTIAL | ADAPT | `scripts/session_save.py`, `bin/kilamu-session`, flag `session_save` | `tests/python/test_session_save.py` | Deterministic summary under `.kilamu/state/sessions/` (not `~/.claude`), secrets redacted, no model call | done, 9 tests, 10/10 mutations caught after the traversal test was given a real target |
| 5 | Local-first state with a warning | OMC | PARTIAL | ADAPT, inside item 11 | `SECURITY.md`, session summary header | same test file | State is already local, overridable and gitignored; the missing part is the warning that it can hold prompts and summaries | done with item 11 (SECURITY.md warning, summary header) |
| 4 | One loop authority per worktree | OMC | MISSING | ADOPT | `scripts/loop_lock.py`, `bin/kilamu-lock`, flag `loop_lock` | `tests/python/test_loop_lock.py` | Exclusive file creation (`O_CREAT|O_EXCL`), stale detection by PID and age; portable, unlike `flock` | done, 14 tests, 11/11 mutations caught; two race mutations were caught only by chance until deterministic tests were added (3/3 repeats each); not yet wired into the orchestrate skill |
| 12 | Context budget per prompt and handoff | ECC | ALREADY HAS | ALREADY HAS | `schemas/handoff.schema.json`, practices 11 and 24 | existing `tests/practices/handoff.test.ts`, `cost-prompts.test.ts` | Already enforced by schema and prompt checks | n/a |
| 13 | Candidate skills from repeated wins | ECC | PARTIAL | Later | `scripts/skill_candidates.py` (planned) | planned | Beyond the 8 item limit of this wave; memory promotion already needs human level confidence. Would write only to `.kilamu/skills-candidates/` and never load anything | later |

## Skipped, and why

| Item | Source | Decision | Reason |
|---|---|---|---|
| Paid or external judgment service | OMC | SKIP | Needs an API key and network; violates zero cost |
| Multi-provider advisors and external CLIs (Codex, Gemini) | OMC, ECC | SKIP | Cost and network use |
| tmux worker panes | OMC | SKIP | Linux and tmux dependency, persistent processes |
| Rate-limit auto-resume daemon | OMC | SKIP | A daemon breaks the no persistence rail |
| Notifications (Telegram, Discord, Slack, webhooks) | OMC, ECC | SKIP | Network; at most later |
| Linux-only named stage profiles (`flock`) | OMC | SKIP, replaced by item 4 | Not portable; exclusive file creation instead |
| Package, npm or marketplace install of either project | OMC, ECC | SKIP | Forbidden by the brief; ideas re-implemented instead |
| AgentShield (external scanner, `npx`) | ECC | SKIP, replaced by item 10 | External tool and network |
