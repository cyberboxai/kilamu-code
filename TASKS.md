# Kilamu Code — Task Backlog

Status values: ✅ done and verified · 🟡 done, not fully verified · ⏳ planned · ⛔ blocked · ❌ dropped.

## Phase 0: Discovery and architecture ✅
- ✅ Repository and environment assessment (empty repository; Node 22.23, Claude Code 2.1.332, Agent Teams flag set)
- ✅ Platform research: `docs/PLATFORM_RESEARCH.md`
- ✅ Architecture and module contracts: `docs/ARCHITECTURE.md`, `src/core/types.ts`
- ✅ ADRs (`docs/TECHNICAL_DECISIONS.md`), risks (`docs/RISK_REGISTER.md`), threat model (`SECURITY.md`)

## Phase 1: Functional MVP ✅
- ✅ Plugin manifest and marketplace; `claude plugin validate` passes; loaded through `--plugin-dir`
- ✅ Six specialist agents and six skills (orchestrate, understand-codebase, investigate, review, resume, setup)
- ✅ Plan intake: normalisation, validation, DAG analysis, conflict serialisation
- ✅ Adaptive mode selection: SINGLE / SUBAGENT / TEAM with rationale
- ✅ Task state machine with VERIFIED reachable only through the engine
- ✅ Verification engine: policy-checked commands, file checks, artifacts, attestations
- ✅ CLI (`bin/kilamu`), diagnostics (`doctor`), init with trust
- ✅ Orchestration through the skill, driven by a model end-to-end (live headless run, 2026-11-29: 4/4 tasks VERIFIED, execution COMPLETED)

## Phase 2: Context intelligence ✅ / 🟡
- ✅ Incremental project index (files, symbols, edges, FTS5)
- ✅ Selective retrieval and budgeted context packs
- ✅ Artifacts, output compression, line-range retrieval
- ✅ Persistent memory with validation, staleness and promotion
- 🟡 Duplicate-read tracking: opt-in Read hook records reads and `kilamu usage` reports repeats (ADR-017). Not observed live; acting on duplicates waits for data
- ✅ PostToolUse automatic compression: opt-in; applied live after fixing the Bash output shape; output at Claude Code's 30,000-character cap is left to Claude Code

## Phase 3: Cost intelligence ✅
Kilamu makes no cost-saving claim. These features measure and bound spend; they do not reduce it.
- ✅ Usage samples from the statusline (MEASURED); labels everywhere
- ✅ Budget estimates, budget stop, model policy, cost per verified task
- ✅ Local deterministic benchmarks (`npm run bench`)
- ✅ A/B benchmark harness (`scripts/ab-bench.ts`). First run on 2026-11-26: 3 tasks × 3 runs, 18/18 verified, overhead measured. Results are in `docs/COST_ENGINE.md`.
- ✅ A/B harness v2: 7 fixtures with reference solutions proven by tests, tracked-files-only trials, seeded arm order, `--isolate`, engagement tracking
- ✅ A/B benchmark at full protocol scale (2026-11-29): 70 trials, 35/35 verified per arm. Kilamu costs +6.9% and engaged in 0/35 sessions
- ✅ Kilamu engagement: session-start hint, on by default (ADR-016). In one probe the model invoked `orchestrate` on its own (+14% cost on that task, n = 1)
- ✅ A/B harness v3: explicit-invocation arm (`--arms A,B,C`), `--plugin-ref`, `--tool-profile wide|narrow` with the wider allow-list
- ❌ Paid A/B run with the hint at scale (63 trials): dropped on 2026-11-29. Kilamu makes no cost-saving claim, so there is nothing for it to prove

## Phase 4: Persistent execution ✅
- ✅ Durable state, checkpoints, bounded retries, attempt-bound verification
- ✅ Session-scoped reconciliation, verify-first, SessionEnd marker, `recover --force`
- ✅ PreCompact preservation instructions and SessionStart orientation (orientation verified live)

## Phase 5: Knowledge graph 🟡
- ✅ Heuristic extractors for TS/JS, Python, Go, Rust, JVM, C-family, C#, SQL, Markdown, config
- ✅ SQL schema intelligence, cross-layer impact (customer_id fixture across 6 layers)
- ✅ PDF text via `pdftotext`
- ✅ ORM and schema mappers for Prisma, TypeORM and ActiveRecord (`db/schema.rb`, migrations, models), plus a Ruby extractor. Code links to their columns, verified by a cross-stack impact test.
- ✅ JPA/Hibernate entity mapping (Java and Kotlin)
- ✅ PHP extractor with Laravel migrations, Eloquent and Doctrine (attributes)
- ✅ Heuristic call graph (CALLS) for TS/JS and Python; impact follows callers
- ⏳ Tree-sitter parsers; call graph for the other languages

## Phase 6: Production readiness 🟡
- ✅ Security review, with HIGH and MEDIUM findings fixed and regression-tested
- ✅ Architecture and code reviews, with must-fix items fixed and regression-tested
- ✅ CI on Linux and macOS × Node 22 and 24 (`.github/workflows/ci.yml`)
- ✅ CI on Windows (Node 22): npm/npx run through node with no shell; POSIX-mode checks skipped there
- ⏳ Live Claude Code session on Windows
- ✅ Plugin icon (`.claude-plugin/icon.png`)
- ✅ Update-safe statusline shim (R-07)

## Next up (priority order)
1. Tree-sitter parsers for TS/JS and Python, downloaded on first use with pinned hashes; the regex extractors stay as the fallback (ADR-019).
2. SUBAGENT mode is chosen but not followed: in the live run the model did all four tasks itself. Make the orchestrate skill's SUBAGENT instructions concrete (one Agent call per independent task, with its brief), then re-check live.
3. Sensitive-path checks on the resolved path as well as the named one, in context packs and memory sources (follow-up from the PR #13 security review).
4. Manual checks in an interactive session (not possible headless):
   - TEAM mode with Agent Teams (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`): a plan with two independent writers forms a team, and the TaskCompleted gate blocks an unverified task.
   - The statusline in the live UI (`kilamu statusline install --scope project`).
   - A session on Windows with Git for Windows: SessionStart orientation, `kilamu verify` running `npm test`.
5. Release prep: version bump, CHANGELOG release section, README claims check.
