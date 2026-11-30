# Technical Decisions (ADRs)

Each decision is listed with its context, choice, rationale and consequences. Superseded decisions stay in the log and are marked as superseded.

## ADR-001: The model plans, the engine decides
- **Context.** Natural-language decomposition needs a model. Bookkeeping, scheduling and verification do not. A model-based classifier on every message would waste tokens (§8.4).
- **Decision.** Claude, guided by the `orchestrate` skill, drafts a JSON plan. The deterministic engine (`kilamu plan create`) then normalises it, validates it, removes conflicts, selects the mode, budgets it, owns task state, and runs verification.
- **Rationale.** Each layer does what it is best at. The engine is unit-testable and explainable, and it costs zero tokens.
- **Consequences.** The quality of a plan depends on the model. The engine rejects structurally bad plans: cycles, missing criteria, unknown roles, read-only roles that own files.

## ADR-002: Built-in `node:sqlite` instead of better-sqlite3
- **Context.** Durable state and FTS5 search are required (§13, §9.2). Native addons need compilation, which breaks plugin installs that run from a git clone with no `npm install`.
- **Decision.** Use Node's built-in `node:sqlite` (`DatabaseSync`). It has FTS5 compiled in and has been unflagged since Node 22.13.
- **Rationale.** Zero runtime dependencies and nothing to compile. (Exception, ADR-019: Tree-sitter is downloaded on first use, pinned and optional.)
- **Consequences.** The API is marked experimental and emits an ExperimentalWarning, which the launcher suppresses. This is tracked as risk R-02.

## ADR-003: Run TypeScript sources directly (no build step)
- **Context.** A plugin installed from a marketplace is a git checkout. It has no build hook.
- **Decision.** Write erasable-syntax TypeScript (no enums, namespaces or parameter properties; `.ts` import specifiers). Node ≥ 22.18 runs it natively. `tsc --noEmit` is used for type-checking only.
- **Consequences.** Node ≥ 22.18 is required, and the launcher enforces this. No `dist/` directory exists to drift out of sync with `src/`.

## ADR-004: Project-local state in `.kilamu/`
- **Decision.** All state lives under `<project>/.kilamu/` (overridable with `KILAMU_DATA_DIR`). That directory contains its own `.gitignore` with `*`, so it is never committed. Kilamu never edits the project's `.gitignore`.
- **Rationale.** Local-first storage (§18). State is easy to inspect, back up (`kilamu export`) and delete. Execution state follows the project.
- **Consequences.** Hooks are no-ops in projects without `.kilamu/`. Kilamu does not create state in every directory the user opens.

## ADR-005: VERIFIED is unforgeable through the CLI
- **Decision.** `ExecutionStore.transition()` rejects `VERIFIED`. Only `applyVerification()` can set it, and it cross-checks a persisted `verification_runs` row with a matching verdict, execution and task. Verification commands run in the engine, which captures their output as evidence artifacts.
- **Revision.** Runs are bound to the attempt they verified (`verification_runs.checkpoint_id`). READY → VERIFYING is allowed only for reconciled verify-first tasks, which closes an unbounded retry loop found in review. Attesters are checked against everyone who started an attempt, not only the current owner.
- **Consequences.** An agent cannot mark itself done. Attestation criteria are the honest escape hatch for judgement calls. They are reported as ATTESTED rather than verified.

## ADR-006: Verification commands run without a shell, behind an argv-template policy (revised)
- **Context.** Plans are written by the model. When `kilamu verify` runs their commands, Claude Code's per-command permission prompt never sees them. Without limits this would be a silent permission escalation (§17).
- **Original decision (superseded).** A program allowlist plus a few inline-code flag checks. The security review showed that this does not confine anything: `node -pe`, `npx pkg`, `npm exec -c`, `git -c alias.x=!cmd` and `docker run` all passed. The model could also widen the allowlist through `kilamu config set`.
- **Decision.** Commands must match an argv template per runner (see SECURITY.md and `src/verification/policy.ts`). No argument may point outside the project. The policy is enforced both at plan creation and at verify time. Extensions live only in user-scope config.
- **Consequences.** Some legitimate pipelines must be wrapped in a package script. The policy is explicit that project tooling executes project code; it is not a sandbox.

## ADR-007: Adaptive mode selection with explicit thresholds
- **Decision.** A pure function maps graph metrics to SINGLE, SUBAGENT or TEAM, and returns every factor it used. The metrics are: total weight, critical path, parallelism bound, writing width, conflicts, and team availability.
  - **TEAM** requires all of the following:
    - at least 2 concurrent writing streams (a task writes if it owns files or has a writing class);
    - no concurrent file conflicts;
    - a parallelism bound of at least 1.6;
    - at least 10 weight per teammate stream (one large or two medium tasks; raised from 5 after review showed two default tasks forming a team);
    - Agent Teams available.
  - Read-only parallel work → **SUBAGENT**.
  - Small or sequential work → **SINGLE**.
- **Rationale.** "Team-first, not team-everywhere" (§3.3). Every teammate is a full Claude instance, so its context initialisation must be paid for by real parallelism.
- **Consequences.** The thresholds are estimates. They are documented in `docs/ORCHESTRATION.md` and will be tuned against benchmark data.

## ADR-008: Model routing through the per-invocation `model` parameter
- **Decision.** Map task class to a model alias. The mapping is configurable in `models.*`. It is emitted in each dispatch brief and passed as the Agent tool's `model` parameter. Each agent definition carries a sensible default `model`.
- **Rationale.** The Agent tool's `model` parameter is the documented highest-priority override. It requires no settings mutation and never touches the main-session model.

## ADR-009: Heuristic extractors before Tree-sitter
- **Decision.** Version 0.1.0 ships regex and line-scanner extractors per language family. Every heuristic edge carries a confidence below 1, and `kilamu coverage` reports each parser's class honestly. Tree-sitter (WASM) is planned for a later release.
- **Rationale.** Zero native dependencies, fast incremental indexing, and enough structure for impact tracing and retrieval. Precision limits are stated, not hidden.

## ADR-010: Do not parse transcripts. Usage comes only from the statusline
- **Decision.** Usage samples are recorded only from the documented statusline payload, labelled MEASURED. Budgets and estimates are labelled ESTIMATED. Per-agent usage is labelled UNAVAILABLE.
- **Rationale.** The transcript format is undocumented (§6.2), and the honesty rules apply (§3.6).
- **Consequences.** Without the HUD installed there are no MEASURED tokens, and cost reports show UNAVAILABLE.

## ADR-011: PostToolUse compression is opt-in and gated in shell
- **Decision.** `context.compressToolOutput` defaults to false. When it is off, the hook script exits before Node starts, using a `grep` on the project config, so normal Bash calls pay roughly 2 ms.
- **Rationale.** Rewriting tool output changes what Claude sees. That should be a deliberate choice. Agents get the same benefit explicitly through `<cmd> | kilamu compress`.
- **Live check (2026-11-29).** The replacement must be Bash's output object, not a string (fixed). Output at Claude Code's read-back cap is left alone, because the hook sees only its head and Claude Code keeps the full output in a file.

## ADR-012: Development team shape
- **Decision.**
  - One lead owns the contracts in `src/core/types.ts`, the schema, orchestration, execution, the CLI, hooks and the plugin surface.
  - Three parallel engineers own disjoint directories:
    - knowledge;
    - context + memory;
    - verification + cost + tools + observability.
  - Shared contracts were frozen before they started.
- **Rationale.** This is the smallest team that parallelises the independent subsystems without concurrent edits to shared files (§4, §26).

## ADR-013: Trust-on-init for project data directories
- **Context.** The security review (H2) showed that a `.kilamu/` committed to a repository is attacker-controlled. A planted DB injected SessionStart text, a planted config widened the policy, and a planted symlinked log redirected writes outside the directory, all with zero clicks.
- **Decision.** A data directory is used only if `kilamu init` registered it in a user-scope trust file. The record binds the realpath to the hash of a random secret token stored in `.kilamu/.trust-token`. Inode identity was tried first and rejected: inode numbers are reused, so a re-created directory could inherit trust. A `.kilamu/` tracked by git, or a non-empty untrusted one, is refused. No command except `init` creates state. All Kilamu writes use symlink-safe temp files.
- **Consequences.** Users run `kilamu init` once per project. Hooks are silent elsewhere.

## ADR-014: Session-scoped recovery
- **Context.** Reconciling every ACTIVE task at any SessionStart released tasks that were still running in another live session (reproduced in review), which led to duplicate dispatch.
- **Decision.** Tasks record the session that started them. SessionStart releases a task only when one of the following holds:
  - it belongs to the restarting session;
  - its session ended (new SessionEnd hook);
  - it has been silent for 2 hours.

  `kilamu recover --force` covers crashes. Release is conservative: a task without a snapshot, or one that owns a directory, is marked *verify first*.

## ADR-015: Search ranking for natural-language queries
- **Context.** Dogfooding showed natural-language queries surfacing docs and stopword matches instead of the relevant source files.
- **Decision.** Drop English stopwords, OR the remaining terms, and apply Porter stemming. Index the file path with a bm25 weight of 3. Boost paths that name a query term and down-weight prose by 0.75.
- **Consequences.** This is a heuristic. A regression test pins the motivating case.

## ADR-016: Session-start engagement hint
- **Context.** In the 70-trial A/B benchmark (`docs/COST_ENGINE.md`), the model never invoked a Kilamu skill on its own. That was 0 of 35 sessions, including a task with four independent deliverables that matches `orchestrate`'s `when_to_use`. SessionStart injected nothing without an ACTIVE execution. So the plugin's always-on cost (skill and agent listings, about 5K tokens) bought nothing: +6.9% cost, equal correctness.
- **Decision.** In a trusted, initialised project with no ACTIVE execution, SessionStart injects a short hint, about 120 tokens (ESTIMATED as chars/4):
  - which skill to invoke for multi-deliverable or cross-module work (`orchestrate`), failures (`investigate`) and impact questions (`understand-codebase`);
  - when *not* to use Kilamu (small single-file edits).

  The hint is on by default and switched off with `kilamu config set hints.sessionStart false`. While an execution is ACTIVE, the existing orientation text is injected instead.
- **Rejected.**
  - **A UserPromptSubmit classifier hook.** It is more targeted, but it runs on every prompt and needs a heuristic classifier with its own failure modes.
  - **Longer skill descriptions.** They are already loaded every session and did not trigger invocation.
- **Consequences.**
  - Every session in an initialised project pays about 120 more tokens.
  - The hint may over-trigger orchestration on small tasks, which costs more than it saves.
  - One probe (n = 1, 0.51 USD, `docs/COST_ENGINE.md`) showed the hint changes behaviour: the model invoked `orchestrate` on its own, at +14% cost on that task.
  - **Settled 2026-11-29:** the founder dropped the paid A/B run and Kilamu makes no cost-saving claim. The hint stays on by default because Kilamu's value (tracked tasks, verified completion, impact analysis, recovery) only exists when it is used. Projects that prefer not to pay its roughly 120 tokens switch it off with `hints.sessionStart`.
## ADR-017: Measure duplicate reads before acting on them
- **Context.** `ReadTracker` existed with no hook feeding it. A hook could tell the model "unchanged since your last read", or even replace the Read result, but the platform facts are uncertain. Checked against the Claude Code docs on 2026-11-29:
  - Claude Code's own handling of unchanged re-reads is not documented.
  - PostToolUse `updatedToolOutput` replaces a built-in tool's output only when it matches the tool's output shape, and Read's shape is not documented.
  - The Read hook payload documents `tool_input.file_path` (absolute) but not `offset` or `limit`.

  A re-read after compaction is also legitimate, because the earlier content is gone.
- **Decision.** Add an opt-in PostToolUse hook on `Read`, `context.trackReads`, off by default and behind a shell `grep` gate, that only **records** reads:
  - per session, path (or path plus range) and content hash, in `file_reads`;
  - repeats of unchanged content counted in `unchanged_repeats` (schema v3);
  - reported by `kilamu usage`, labelled MEASURED.

  It never changes the tool output.
- **Rejected.**
  - **Replacing repeated Read results with a stub.** It depends on an undocumented output shape, and is wrong after compaction.
  - **A PreToolUse "already read" note.** It adds tokens on every repeat, before we know repeats are frequent.
- **Consequences.**
  - This yields measured data on how often agents re-read unchanged files, for example in a later A/B arm.
  - Acting on it is a separate decision.
  - **Cost (MEASURED, 2026-11-29, load average about 3.4, Node 22.23, median of 15).**
    - Off: about 8 ms per Read (the shell gate only).
    - On: about 0.78 s per Read, through a slim entry point (`src/context/read-hook-main.ts`). The full CLI would cost about 1.5 s.
    - The time is Node start-up (about 170 ms), TypeScript type stripping (about 200 ms fixed, plus per file) and opening the database.
  - So tracking is for measurement sessions, not for always-on use.
  - Reducing the start-up cost of every `kilamu` process is tracked separately: every hook and CLI call costs about 1–1.4 s today.
## ADR-018: Process start-up: load only what a process uses
- **Context.**
  - **Cost.** Kilamu runs its TypeScript through Node's type stripping, with no build step (ADR-001), so every process pays per loaded module. Node 22's compile cache does not cover stripped TypeScript: about 200 ms is fixed initialisation, and the rest grows with the module graph.
  - **Cause.** Every `kilamu` process loaded nearly the whole CLI (64 of 70 modules). `App` imported every service statically, and the launcher started a second `node` process only to check the version.
  - **Result.** About 1.3 s for every hook, statusline render and command, MEASURED. That included the SessionStart hook in projects that never ran `kilamu init`.
- **Decision.**
  1. **`CoreApp`** (`src/core-app.ts`: runtime, executions, events, usage, session) for hooks and the statusline. `App extends CoreApp` adds knowledge, memory, artifacts and verification for commands.
  2. **`cli.ts`** loads command modules, hooks, statusline, doctor and config with dynamic `import()` on demand. Its static graph is 10 modules; the no-op hook path loads 7.
  3. **Hook fast path.** `cli/hook-gate.ts` handles the hook prelude (parse the payload, update the plugin-root pointer, check trust) without loading the hook modules. Projects without Kilamu state end there.
  4. **Opt-in Bash compression** loads its modules inside the handler.
  5. **Launcher.** It execs one plain-JS entry (`src/entry.mjs`) that checks the Node version, then imports the CLI. Its warning filter (`src/warnings.mjs`) hides only `ExperimentalWarning`, honours `NODE_NO_WARNINGS`, `--no-warnings` and `--trace-warnings`, and prints in Node's format.

  `tests/unit/core/startup-graph.test.ts` pins the static graphs of these entry points.
- **Rejected.**
  - **`createRequire()` of the `.ts` modules for lazy synchronous getters.** It works on Node 22.23, but under vitest it loads a second, native copy of each module, and `isKilamuError` relies on `instanceof`.
  - **A build step.** It conflicts with ADR-001.
- **Consequences.** MEASURED on 2026-11-29, side by side with `main`, median of 11, load average about 3.3:

  | | before | after |
  |---|---|---|
  | SessionStart, project without Kilamu | 1,272 ms | 552 ms |
  | hooks with Kilamu (session-start, pre-compact, task-completed) | about 1,290 ms | about 860 ms |
  | statusline render | 1,338 ms | 926 ms |
  | `version` | 1,351 ms | 547 ms |
  | `config get` | 1,268 ms | 624 ms |
  | `search` | 1,238 ms | 1,083 ms |

  The remaining floor, about 0.5 s, is Node start-up plus type-stripping initialisation.

## ADR-019: Tree-sitter parsers, downloaded on first use
- **Context.** The heuristic extractors are line and regex scanners. The call-graph reviews (PR #12) kept finding their limits: regex literals and nested templates confusing the lexer, wrong ranges for arrows without semicolons, calls attributed by line. Plugin installs clone the repository and never run `npm install`, so an ordinary dependency would not reach users, and the grammars' npm packages also build native addons on install.
- **Decision.** Kilamu uses Tree-sitter's WebAssembly build (`web-tree-sitter`) with prebuilt grammars for TypeScript, TSX, JavaScript and Python, and downloads them on first use. The founder chose this over vendoring the 4 MB of `.wasm` files in the repository.
  - **Pinned.** `src/knowledge/treesitter/manifest.ts` pins each package version, its npm SHA-512 tarball integrity and the SHA-256 of every extracted file. Only listed files are extracted, and only regular files are read from the archive.
  - **Fetched once.** The first indexing run (`kilamu index`, or `search`/`symbols`/`impact`/`context` on an empty index) in a project with TS/JS or Python files downloads about 5.7 MB from `registry.npmjs.org` into `<user config dir>/tree-sitter/r<REVISION>`, after a notice on stderr. Downloads are capped at each tarball's pinned size; a failure is not retried for 10 minutes. Later runs use the cache.
  - **Loaded from verified bytes.** Each cached file is read once, checked against its SHA-256 in memory, and only those bytes run: the JS from a fresh private copy, the WASM runtime and grammars as buffers. The cache must be private (owned by the user, not group/other-writable, regular files only) or it is refused. A security review demonstrated the race this closes: with hashes checked on one read and code loaded from another, a process able to write the cache could swap a file in between.
  - **Fallback.** Offline, on a failed check, or with `indexing.treeSitter` set to `"off"` (or `KILAMU_TREESITTER=off`), indexing uses the heuristic extractors, and `kilamu index` says why.
  - **Scope.** The tree replaces only declarations (exact ranges) and call sites (with their exact caller). Imports, ORM mapping, routes and heritage still come from the heuristic extractors, so names and edges keep the same shape. The parser identity changes (`ts-js-tree-sitter`, `python-tree-sitter`), so turning it on or off re-indexes exactly the affected files, and coverage reports `structural-syntax`.
- **Rejected.**
  - **Vendoring the files in git.** Works offline at once, but adds about 4 MB of binaries to the repository.
  - **npm dependencies.** Never installed by a plugin clone; the grammar packages also run native builds on install.
  - **A full tree-based rewrite of the extractors.** More risk for little gain: imports, ORM and routes were already reviewed and tested.
- **Consequences.**
  - **This is an exception to "zero runtime dependencies" (ADR-002) and to "no network calls" (SECURITY.md).** It is one integrity-pinned download from one host, declared in `plugin.json` (`network.hosts`), and it can be turned off.
  - The runtime (`web-tree-sitter.mjs`) and each grammar `.wasm` execute in the `kilamu` process with the user's privileges: Emscripten side modules can carry JavaScript the runtime evaluates, so grammars are trusted code, not sandboxed data. Pins guard against tampering after review, not against a malicious pinned release, so a change of pin is a reviewed code change.
  - Naming follows the heuristic extractors with one deviation: constructors become `Class.constructor` symbols, so calls inside them have a caller. Python decorator calls belong to the decorated function, as in the heuristic; TypeScript decorators on their own line and class field initialisers have no caller, also as before.
  - When the tree has syntax errors (Flow annotations in `.js`, say), heuristic declarations the tree lacks are kept; edges whose symbol the tree shows is not code (a class inside a template string) are dropped. A file the tree could not parse keeps the heuristic parser identity.
  - Indexing is slower. A full `kilamu index --rebuild` of this repository (264 files, 188 of them TS/JS or Python) took 6.5–7.7 s with Tree-sitter against 2.4–3.3 s without, about 2.5× (MEASURED, 2026-11-29, two runs each). It only matters on the first index and for changed files.
  - Go, Rust, JVM, C-family, C#, Ruby and PHP stay heuristic.

## ADR-020: Session telemetry from async hooks, in its own database
- **Context.** The HUD directive asks for counters of tools, skills, MCP servers, subagents, teammates and Kilamu hooks per Claude Code session, and forbids estimates. The statusline input carries none of these. Hook payloads do carry what is needed (`tool_use_id`, `agent_id`, `mcp_server`, `duration_ms`; code.claude.com/docs/en/hooks, checked against Claude Code 2.1.332). Counting means one hook process per tool call.
- **Decision.**
  - **Async hooks.** `hooks/telemetry.sh` is registered with `async: true` on PostToolUse, PostToolUseFailure, SubagentStart, SubagentStop, TaskCreated, TeammateIdle, UserPromptExpansion and PostCompact, so it never delays the session. The shell gate exits without starting Node unless the project has Kilamu state; the slim entry `src/observability/session-telemetry/hook-main.ts` imports only what recording needs. SessionStart, SessionEnd and TaskCompleted are recorded by the existing synchronous handlers, so no platform event is observed twice.
  - **Deduplication by correlation id.** Events carry a dedup key (`tool:<tool_use_id>`, `subagent:start:<agent_id>`, ...); `UNIQUE(session_id, dedup_key)` makes re-deliveries no-ops. Counters are materialized per resource in the same transaction, so readers never scan the ledger.
  - **A separate database, `.kilamu/state/telemetry.db`, with `synchronous = OFF`.** Measured 2026-11-30 on the development machine (ext4): a hook process writing to `execution.db` paid four fsyncs (WAL creation, then the checkpoint and WAL removal on close), one of them 0.69 s, for 2.0–2.8 s wall time per run. With fsyncs off the write and close take about 10 ms and the run about 0.65 s wall (about 1 s CPU), the rest being Node start-up and type stripping. Turning fsync off is acceptable only for expendable data, so telemetry lives apart from the durable execution state, which keeps `synchronous = NORMAL`.
  - **Telemetry is on by default** in initialized projects (`telemetry.enabled`), local only, and never stores tool inputs or outputs (except a redacted one-line error summary for failed calls).
- **Rejected.**
  - **Telemetry tables in `execution.db`.** The fsync cost above on every tool call, and lock contention with task state.
  - **`synchronous = OFF` on `execution.db`.** An OS crash could corrupt durable task state.
  - **A shell-only spool file.** Parsing JSON in `sh` is fragile, and writing into the data dir before the trust check would follow planted symlinks.
  - **PreToolUse as well.** Doubles the process count for a "currently running tool" display.
- **Consequences.** An OS crash or power loss can lose or corrupt telemetry; the next hook that hits the damage (on open or on a write) moves the file aside and starts a fresh one, keeping the newest three quarantined copies. Each tool call costs one background Node process in initialized projects. Retention: sessions idle for `telemetry.retentionDays` (default 30) are deleted at session start, at most once a day, and each session's ledger is capped at 20,000 events (counters stay exact).
- **Addendum (HUD, same PR series).** The statusline had the same problem: it wrote a usage sample to `execution.db` on most assistant messages (0.65–0.9 s for the write plus 0.4–0.65 s for the checkpoint on close, measured) and updated `meta.last_session_id` on every refresh. Usage samples now live in `telemetry.db` (its migration v2; samples recorded before stay in `execution.db` unread, so execution usage counts from the first new sample), and the session id is written only when it changes. A refresh that records nothing now costs about 0.8 s, almost all Node start-up and TypeScript loading (the ADR-018 floor).
  Consequence: execution budgets (`kilamu cost`, the `shouldStop` budget check, the HUD's `budget:`) now rest on expendable data. If `telemetry.db` is quarantined or deleted, measured usage restarts from the next sample and under-counts, so the budget stop is best-effort after a telemetry reset. `kilamu export` no longer includes usage samples, and the legacy rows in `execution.db` are left in place, unread.
