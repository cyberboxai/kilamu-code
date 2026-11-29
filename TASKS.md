# Kilamu Code — Task Backlog

Status values: ✅ done and verified · 🟡 done, not fully verified · ⏳ planned · ⛔ blocked.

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
- 🟡 Natural-language orchestration through the skill. CLI path verified; autonomous model-driven run not executed.

## Phase 2: Context intelligence ✅ / 🟡
- ✅ Incremental project index (files, symbols, edges, FTS5)
- ✅ Selective retrieval and budgeted context packs
- ✅ Artifacts, output compression, line-range retrieval
- ✅ Persistent memory with validation, staleness and promotion
- 🟡 Duplicate-read tracking: opt-in Read hook records reads and `kilamu usage` reports repeats (ADR-017). Not observed live; acting on duplicates waits for data
- 🟡 PostToolUse automatic compression: opt-in, not exercised live

## Phase 3: Cost intelligence 🟡
- ✅ Usage samples from the statusline (MEASURED); labels everywhere
- ✅ Budget estimates, budget stop, model policy, cost per verified task
- ✅ Local deterministic benchmarks (`npm run bench`)
- ✅ A/B benchmark harness (`scripts/ab-bench.ts`). First run on 2026-11-26: 3 tasks × 3 runs, 18/18 verified, overhead measured. Results are in `docs/COST_ENGINE.md`.
- ✅ A/B harness v2: 7 fixtures with reference solutions proven by tests, tracked-files-only trials, seeded arm order, `--isolate`, engagement tracking
- ✅ A/B benchmark at full protocol scale (2026-11-29): 70 trials, 35/35 verified per arm. Kilamu costs +6.9% and engaged in 0/35 sessions
- ⏳ Kilamu engagement: make the plugin get used when it should (SessionStart hint or prompt hook) and benchmark the overhead
- ⏳ A/B arm with explicit `/kilamu-code:orchestrate`, plus a wider trial allow-list (`sed`, `python3`, in-directory shell compounds)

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
1. Fix Kilamu engagement: it was never invoked in 35 A/B sessions. Then re-run the A/B with an explicit-invocation arm (needs consent). Tune mode thresholds from the data.
2. Live TEAM-mode execution test with Agent Teams in an interactive session.
3. Live validation of PostToolUse compression and SessionEnd.
4. Tree-sitter extractors for TS/JS and Python.
