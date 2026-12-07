# Changelog

All notable changes follow [Keep a Changelog](https://keepachangelog.com/) and SemVer.

## [Unreleased]
### Added
- **Principles adopted from oh-my-claudecode and ecc (MIT, re-implemented, not copied; `THIRD_PARTY_NOTICES.md`, `docs/adoption/`).** All off by default; each switch is in `.kilamu/config.json`. Python 3.11 standard library, zero cost tests.
  - `kilamu-evidence` (`features.evidence_gate`): goal file and append-only evidence ledger; a goal is done only when every criterion's latest run passed and its log is intact; runs capped by `policies.evidenceMaxRuns`.
  - `kilamu-review` (`features.fresh_review`): deterministic reviewer bundle (criteria, diff, changed files; no commit messages or author notes) and a verdict validator that refuses self-review.
  - Hook profiles `policies.hookProfile` = `none`, `minimal`, `core`, `full` (default `full`, the previous behaviour). The guard now asks before `kilamu config set` changes the profile.
  - `kilamu-own` (`features.install_manifest`): manifest of owned files with hashes; `doctor` reports drift, missing files and duplicate Kilamu hooks, skills or agents; `uninstall` removes only unchanged owned files.
  - `kilamu-scan` (`features.config_scan`): local scan of prompts, agents, hooks, settings and MCP config; exit code by `policies.scanFailOn`.
  - `kilamu-preflight` and `hooks/preflight.sh` (`features.preflight`): advisory pre-flight scan of commands, plans, briefings and the workspace; `policies.preflightMode` = `ask` asks on high findings.
  - `kilamu-session` (`features.session_save`): deterministic, redacted session summary under the project's state directory, and `resume`.
  - `kilamu-lock` (`features.loop_lock`): one loop per worktree through exclusive file creation, stale detection by pid and heartbeat.
- **Multi-agent practices conformance.** 30 practices implemented, each with a zero cost check (`npm run check:all`, `scripts/check_practices.py`, `PRACTICES_STATUS.md`, `FINAL_REPORT.md`): complexity triage, delegation depth and chain length caps, `kilamu merge` for isolated writer branches, schema validated handoffs with the verbatim user goal, a PreToolUse safety guard (`hooks/guard.sh`, `KILAMU_GUARD=off` to disable), no diff progress detection, `maxTurns` per agent, a wall clock cap, cost per task, and a schema validated `runLog` in `kilamu report --json`.
- **HUD documentation.** README section with output rendered by the implementation (sample statusline payload, test hook events), `docs/HUD_TROUBLESHOOTING.md`, and updates to PROGRESS, KNOWN_ISSUES, ARCHITECTURE, PLATFORM_RESEARCH, PLATFORM_COMPATIBILITY and TESTING. Verified live on 2026-11-30 in an interactive Claude Code 2.1.332 session: session telemetry from the async hooks, and the `KILAMU_SESSION_ID` export through `CLAUDE_ENV_FILE`.
- **Terminal Intelligence and `kilamu hud`.**
  - `kilamu hud show` is a boxed session dashboard (views full, analytics and verbose) with a computed system status. `kilamu hud watch` redraws it live.
  - `kilamu hud log [--follow]` is a structured activity log built from telemetry and Kilamu's own events: plan, verification, execution status, agents, tools, skills, compaction. It supports verbosity levels quiet, normal, verbose and debug. Successful tool calls are grouped and failures are never hidden.
  - `kilamu hud preset|verbosity [--scope user]`, `diagnostics`, `reset`, `setup` and `uninstall`.
  - A session banner via Claude Code's `systemMessage` on startup and resume, per `terminal.verbosity`. It is shown even with `hints.sessionStart` off: that setting controls what the model is told, not the banner. `kilamu hud verbosity quiet` silences the banner.
  - `kilamu report` adds the session activity measured by telemetry.
  - New `terminal.*` settings, user-scope or per project, and a `/kilamu-code:hud` skill.
  - The statusline keeps each session's last parsed input in `telemetry.db` (migration v3) so the dashboard can show it.
  - Documentation: `docs/TERMINAL_EXPERIENCE.md` and `docs/VERBOSITY_CONFIGURATION.md`.
- **Kilamu HUD (statusline rewrite).** `focused` (default) and `full` start with a fixed three line layout:
  1. the installed Kilamu Code version, the git branch and its state symbols (`+` staged, `!` modified, `?` untracked, `↑`/`↓` ahead/behind, `=` conflicts, `$` stashes, `✓` clean and in sync; `@sha` when detached), from one cached git probe;
  2. model, effort, thinking, 5-hour and 7-day usage with reset countdowns (subscribers only), session time, context with bar and tokens, Claude Code's estimated cost (`~`) and the cache read share;
  3. session counters from telemetry: tool calls, failures, skill invocations, MCP tool calls, running and spawned subagents, Kilamu hooks fired/enabled, and teammates once one was observed.

  While a Kilamu execution exists a fourth line shows its tasks, agents, blockers and budget; `full` adds token, counter and agent detail rows; `minimal` is one line. A missing value shows `?` (`n/a` for the usage limits), never an estimate. A line wider than `COLUMNS` drops whole fields from its right end. Claude Code's version is not shown. Golden fixtures pin the exact output. Glyphs are emoji, Unicode or ASCII, detected automatically, and `NO_COLOR` is honoured. Settings live in `hud.*` (user file `~/.config/kilamu-code/config.json`, then project), and `kilamu doctor` reports an invalid one. `statusline install` writes `refreshInterval` from `hud.refreshIntervalSec` (default 15 s). Every metric's source and label are in `docs/STATUSLINE_DATA_SOURCES.md`, generated from code and checked by a test. Metrics gain the `PLATFORM_REPORTED` label.
- **Session telemetry (ADR-020), the data layer of the upcoming Kilamu HUD.** In initialised projects, async hooks record per Claude Code session: tool calls (once per `tool_use_id`, success/failure, duration), skills (Skill tool and slash commands), MCP servers and tools, native subagents (by `agent_id`), teammates and team names, Claude Code tasks, compactions, and executions of Kilamu's own hooks. Data stays local in `.kilamu/state/telemetry.db`, a separate database written without fsync. Tool inputs and outputs are never stored; a failed call keeps a redacted one-line error summary (at most 160 characters). `kilamu telemetry show|sessions|reset|prune` inspects it. On by default; `kilamu config set telemetry.enabled false` turns it off, and sessions idle for `telemetry.retentionDays` (default 30) are deleted at session start. Each tool call costs one background Node process (about 0.65 s wall, measured); hooks never wait for it.
- **Tree-sitter parsers for TS/JS and Python (ADR-019).** The first `kilamu index` in a project with those files downloads the pinned `web-tree-sitter` runtime and grammars (about 5.7 MB) from the npm registry, checked against pinned SHA-512 and SHA-256 hashes, and caches them per user. Declarations then have exact ranges and calls come from the syntax tree, so strings, regex literals, templates and JSX can no longer fake or hide a call. Offline, or with `indexing.treeSitter: "off"`, indexing uses the heuristic parsers. `kilamu doctor` and `kilamu index` report the state, and coverage shows `structural-syntax`.
- **Knowledge graph: call graph.** The TS/JS (parser version 3) and Python (parser version 2) extractors emit `CALLS` edges for calls that resolve locally, through `this`/`self`, or through a named or namespace import. `kilamu impact` follows callers, ranking them above files that only import. Both languages are re-indexed. Template literals nested inside `${}` are now lexed correctly, and arrows with an expression body no longer extend past their line in code without semicolons.
- **Windows CI** (Node 22). On Windows, `npm` and `npx` verification commands run through `node` with npm's CLI script, still without a shell. Other `.cmd`/`.bat` programs fail with an explanation.
- **Knowledge graph: PHP.**
  - A new PHP extractor: symbols, imports, Laravel routes.
  - Laravel migrations are read as schema and indexed before code.
  - Eloquent models and Doctrine attribute entities are mapped, so `kilamu impact` reaches PHP code.
- **Knowledge graph: JPA/Hibernate.** The JVM extractor (parser version 2) maps `@Entity` classes in Java and Kotlin. Explicit names are used where given, otherwise Spring Boot's snake_case. Kotlin primary-constructor properties are covered, owning relations produce foreign keys, and `kilamu impact` follows columns into JPA entities.
- **Duplicate-read measurement (ADR-017).** An opt-in PostToolUse hook on `Read` (`context.trackReads`) records reads per session. `kilamu usage` reports repeats and unchanged repeats (MEASURED), and schema v3 adds `file_reads.unchanged_repeats`. The hook never changes tool output.
- **SessionStart engagement hint (ADR-016).** In an initialised project with no active execution, Kilamu tells the model when to use `orchestrate`, `investigate` and `understand-codebase`, and when not to. It is about 120 tokens, on by default, and switched off with `kilamu config set hints.sessionStart false`. Its effect is not yet benchmarked.
- **Knowledge graph: Prisma, TypeORM and ActiveRecord.**
  - Prisma: a new `prisma` language and extractor (models, `@map`/`@@map`, `@relation` foreign keys).
  - TypeORM: `@Entity` mapping in the TS/JS extractor, which moves to parser version 2 (re-indexes TS/JS).
  - Ruby: a new extractor for classes, modules and methods, plus ActiveRecord `db/schema.rb`, migrations and models.
  - `kilamu impact` now follows a column across all of these stacks.
- **A/B harness v3.** New options: `--arms A,B,C` (arm C invokes `/kilamu-code:orchestrate` explicitly), `--plugin-ref <git ref>` (stage the plugin from a branch, with the commit recorded and reused on resume) and `--tool-profile wide|narrow` (`wide` removes the shared denial churn). The default two-arm order is unchanged for a given seed.
- Full A/B benchmark run (70 trials, `docs/benchmarks/ab-2026-11-29-04-44-14.*`). Correctness was equal at 35/35 per arm. Kilamu as installed costs +6.9% and was never engaged. Details are in `docs/COST_ENGINE.md`.
- A/B harness v2: 4 new fixtures (`schema-rename`, `security-fix`, `log-triage`, `multi-feature`), plus reference solutions for all 7 that tests prove solvable. Also new: seeded arm-order shuffling (`--seed`), `--isolate`, per-trial loaded plugins and Kilamu engagement from `stream-json`.
- GitHub Actions CI: typecheck and tests on Linux and macOS × Node 22 and 24, plus `claude plugin validate`. Actions are SHA-pinned, with a read-only token.
- First A/B benchmark run against plain Claude Code (`docs/benchmarks/ab-2026-11-26-07-11-19.{json,md}`). Results and caveats are in `docs/COST_ENGINE.md`.
- `repository` and `homepage` in the plugin manifest. The README install instructions point at `cyberboxai/kilamu-code`.

### Changed
- Default `execution.maxRetries` is 1 (was 2). Attestation only tasks and dependency chains longer than 12 tasks are rejected at plan time. Large debugging tasks route to opus. See `FINAL_REPORT.md` for every behaviour change and how to revert it.

### Fixed
- **Statusline refresh no longer pays fsyncs.** It wrote a usage sample to `execution.db` on most assistant messages (1–1.5 s of fsync, measured) and the session id on every refresh. Samples now go to `telemetry.db` (ADR-020 addendum), and the session id is written only when it changes. Samples recorded before the upgrade are not read, so an execution in progress counts its usage from the first new sample.
- **Function ranges in the heuristic TS/JS parser.** Without Tree-sitter, a `{` in a parameter or return type (`opts: { x?: boolean }`, `): { a: T } {`, `<T extends { n: number }>`) was taken for the function body. The range then ended on the signature line, and the calls inside were lost or misattributed. This affected 68 of 635 functions in this repository, after the regex-literal fix below. The parser now reads the signature first. A signature with no body (an overload, `declare function` or abstract method, with or without a semicolon) ends where its signature ends. Measured against Tree-sitter, on top of the regex-literal fix, across this repository, its tests, vitest, postcss and chai: ranges ending early went from 172 to 0. In this repository, the caller/callee pairs that match Tree-sitter's went from 466 to 550 (of 579), and none disagree with it. The TS/JS parser version is now 4, so existing indexes re-read these files.
- **Regex literals in the heuristic TS/JS parser.** Without Tree-sitter, a regex containing a quote or backtick (`` /`/g ``) opened a string that blanked the rest of the file, losing its calls and cutting its function ranges short (this repository's `php.ts` had 0 of its 31 calls). The lexer now skips regex literals. On this repository, its tests, vitest, postcss and chai, it finds 89 more calls, all confirmed by Tree-sitter, and loses none.
- **Orchestration planned after the work.** In a live headless run the model implemented every task before writing the plan, so the selected SUBAGENT mode was never used. The orchestrate skill now says to plan before editing and that the lead does not implement delegated tasks, and `kilamu plan create` notes owned files that already have uncommitted changes (paths taken literally; git runs with hooks, fsmonitor, filters, submodule recursion and network fetches switched off, so repository config cannot run a program through this check). Re-verified live: the model planned first and dispatched four developer subagents.
- **PostToolUse compression never applied.** Claude Code accepts a replacement for Bash output only in Bash's own shape (`stdout`, `stderr`, `interrupted`, `isImage`) and silently ignored the plain string Kilamu sent. Found by a live headless check, fixed and re-verified live. Output at Claude Code's read-back cap (30,000 characters by default) is no longer replaced: the hook sees only its head, and Claude Code keeps the full output in a file.
- **Sensitive files behind a harmless name.** Context packs, memory sources and the read hook checked the sensitive-file rules against the path as named only, so a symlink such as `notes.md → .env` passed. They now also check what the path resolves to, as `readProjectFile` already did (follow-up from the PR #13 security review).
- **Path containment (security).** `safeResolve` now checks the nearest existing path, so a not-yet-created file under a symlinked directory that points outside the project is rejected, and so is a dangling symlink. Before, only paths that already existed were checked, so `kilamu memory export --dir` could write outside the project through a planted symlink.
- **Start-up time (ADR-018).** Every `kilamu` process used to load nearly the whole CLI, taking about 1.3 s. Now:
  - hooks use a lighter `CoreApp`, and commands load on demand;
  - in a project without Kilamu, hooks finish without loading the hook modules;
  - the launcher starts one Node process instead of two.

  Times, MEASURED, side by side: SessionStart in a project without Kilamu 1.27 s → 0.55 s; hooks with Kilamu about 1.29 s → 0.86 s; statusline 1.34 s → 0.93 s; `version` 1.35 s → 0.55 s.
- **CLI lookup.** Commands are looked up with `Object.hasOwn`, so names like `constructor` are reported as unknown.
- **Hook failures.** Every failure inside `kilamu hook` exits 0, never a hook error. That includes an oversized stdin payload and a failed import.
- **Cross-layer linking.** Indexing now covers every schema source before any code file. Previously a code file indexed before a non-SQL schema source (for example `prisma/schema.prisma`) missed its columns for that run.
- **Trial inputs.** The A/B harness copies only a fixture's git-visible files, so ignored local state no longer leaks into trials.
- **Tamper check.** The hash now covers nested directories and uses the trial copy as its baseline.
- **Plugin copy.** Arm B gets a staged copy of the plugin instead of the repository root, which kept the reference solutions discoverable.
- **Isolation.** `--isolate` aborts when arm B does not load exactly arm A's plugins plus Kilamu.
- **Built-in plugins.** Built-ins that differ between arms (`cc-plugin-*`) are tolerated and recorded. The easel chart tool is disallowed in both arms. Denied tool calls are recorded per trial.
- **Trial environment.** Trials no longer inherit the parent Claude Code session's environment: session id, messaging socket, Agent Teams flag and `KILAMU_SESSION_ID`.
- **Missing costs.** Timed-out sessions keep their partial stream, and missing costs are reported, not counted as 0.
- **Log-triage log.** The log is no longer dropped by the `*.log` ignore rule.
- `scripts/ab-bench.ts` records the output directory relative to the repository, so result files do not leak absolute local paths.

## [0.1.0] — 2026-11-25
### Fixed before release (independent architecture, security and code reviews)
- **Verification command policy.** The program allowlist became argv templates per runner. Arguments are confined to the project, plans are checked at creation, and the policy can only be widened from user scope. Timeouts kill the whole process group.
- **Trust-on-init for `.kilamu/`.** A shipped or git-tracked data dir is ignored or refused. Logs are written with O_NOFOLLOW, symlinked artifact paths are refused, and no command creates state uninvited.
- **Execution integrity.**
  - Verification runs are bound to an attempt, and every verify consumes an attempt (bounded retries).
  - The self-attestation guard now covers everyone who started an attempt.
  - Transitions are atomic and guarded on their expected status.
  - Readiness is computed to a fixpoint.
  - Executions whose tasks are all cancelled become CANCELLED; executions completed with cancellations report PARTIAL.
  - Unblocks are capped, and finished executions can no longer be cancelled.
- **Session-scoped recovery** plus a SessionEnd hook. Verify-first applies to unprovable changes and is never re-dispatched blindly.
- **Redaction and input safety.**
  - Plan, summary, reason and verification text are redacted at storage.
  - More secret formats and sensitive paths are recognised.
  - Sensitive `--file` arguments are refused, and parse errors no longer echo input.
  - Brief commands are shell-quoted, fence labels sanitised, and repo-derived CLI output stripped of control characters.
- **CLI.**
  - `--help` never executes a command.
  - `--json` and subcommands parse in any order.
  - `kilamu config` runs before the app opens; `config reset` repairs a broken config (with a backup).
  - `doctor` exits non-zero on failure.
  - `verify` on a VERIFIED task is idempotent.
  - Memory evidence must resolve to a real VERIFIED run or artifact.
- **Search ranking** for natural-language queries: stopwords, stemming, indexed and weighted path, prose down-weighting.
- **Mode selection.** The TEAM gate rose to ≥ 10 weight per teammate, conflicts are reported after serialisation, and "writing" is decided by owned files or class.
- **DB.** `busy_timeout` is set before WAL, migrations re-check under the write lock, and the full integrity check moved to `doctor`.

### Added
- Plugin icon (`.claude-plugin/icon.png`).
- Update-safe statusline: settings point to a user-scope shim that follows the plugin root refreshed by each SessionStart.
- Claude Code plugin with a manifest, a single-plugin marketplace, 6 specialist agents, 6 skills (orchestrate, understand-codebase, investigate, review, resume, setup), and 5 lifecycle hooks.
- `kilamu` CLI that runs TypeScript directly on Node ≥ 22.18 with zero runtime dependencies.
- Orchestration engine:
  - plan normalisation and validation, DAG analysis, and serialisation of file-ownership conflicts;
  - deterministic SINGLE/SUBAGENT/TEAM mode selection that explains its choice;
  - dispatch briefs with model routing.
- Execution persistence:
  - SQLite (`node:sqlite`) with versioned migrations and a guarded task state machine (VERIFIED only through the verification engine);
  - checkpoints, bounded retries, session-start reconciliation, and compaction preservation.
- Verification engine:
  - detection of project checks;
  - acceptance criteria of five kinds: command, file_exists, file_contains, artifact, and attestation;
  - no-shell, allowlisted execution with evidence artifacts.
- Knowledge graph:
  - incremental indexing with gitignore and sensitive-file exclusion;
  - heuristic extractors for TS/JS, Python, Go, Rust, Java/Kotlin, C/C++, C#, SQL, Markdown and config files;
  - FTS5 search, cross-layer impact tracing, and PDF text extraction via `pdftotext`.
- Context engine:
  - content-addressed artifacts with redaction;
  - log compression for vitest/jest, pytest, go, cargo, tsc, eslint, npm and tracebacks;
  - budgeted context packs and read-dedup tracking.
- Persistent memory with validation, staleness detection, promotion rules and Markdown/JSON export.
- Cost intelligence:
  - statusline usage samples (MEASURED);
  - budget estimates (ESTIMATED);
  - model policy, and cost per verified task.
- Observability: events, the statusline HUD with install and rollback, and `kilamu doctor`.
