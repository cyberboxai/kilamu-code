# Roadmap

Priorities are ordered by expected impact on verified engineering output. Kilamu makes no cost-saving claim.

## 0.2 — Precision and measurement
1. Tree-sitter (WASM) parsers for TS/JS and Python, replacing the heuristic extractors for call and reference edges. Confidence is reported per parser.
2. Live validation of the PostToolUse `updatedToolOutput` compression for Bash, then a decision on whether to enable it by default.

Shipped from this list: the update-safe statusline shim. Dropped: further paid A/B benchmark runs (2026-11-29).

## 0.3 — Orchestration depth
1. Worktree isolation (`isolation: worktree`) for TEAM writers, with an explicit integration and merge step.
2. Re-planning: amend an active execution (add, split or cancel tasks) without starting over.
3. Mode-threshold tuning from real executions.
4. Per-task budget enforcement from SubagentStop timing where the platform exposes it.

## 0.4 — Knowledge
1. API contract ingestion (OpenAPI/GraphQL) and infrastructure graphs (Terraform, Kubernetes). ORM mapping for Prisma, TypeORM, ActiveRecord, JPA/Hibernate, Eloquent and Doctrine has shipped.
2. Optional semantic retrieval, only where it is measured to beat deterministic retrieval.
3. Memory: automatic proposals of execution memories from verified runs, with human confirmation.

## Later
- Optional external providers, explicitly configured and authorised by the user.
- CI on Windows/WSL. Linux and macOS already run in CI.
