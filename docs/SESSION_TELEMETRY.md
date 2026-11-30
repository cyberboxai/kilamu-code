# Session telemetry

Kilamu records what happens in each Claude Code session (tool calls, skills, MCP servers, subagents, teammates, its own hooks) so the HUD can show real counts instead of estimates. This page describes what is recorded, how, and where the numbers can be wrong. The decision record is ADR-020 in [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md).

## What is recorded

Only in projects where `kilamu init` ran (a trusted `.kilamu/`), and only while `telemetry.enabled` is true (the default).

| Counter | Observed through | Counted by | Notes |
|---|---|---|---|
| Tool calls | `PostToolUse`, `PostToolUseFailure` | `tool_use_id` | Main thread and subagents. A call reported as success and later as failure counts once, as failed. |
| Distinct tools | same | tool name | |
| Skills | `PostToolUse` of the `Skill` tool (`tool_input.skill`), `UserPromptExpansion` with `expansion_type: slash_command` | skill name; expansion by `prompt_id` | The Skill tool's input field is not in the hooks reference; it was confirmed from Claude Code transcripts. Every typed slash command that expands counts, since custom commands are skills. |
| MCP servers, tools, calls, errors | `PostToolUse*` of `mcp__<server>__<tool>` tools | `mcp_server.name` when sent, else the name prefix | Only servers that were *used*. Configured or available servers are not observable through a supported API. |
| Subagents | `SubagentStart`, `SubagentStop` | `agent_id` | Active = started and not stopped. Claude Code reports no failure for a subagent, so `failed` stays 0. The Agent tool's `resolvedModel` is attached to an existing subagent row only. |
| Teammates, team names | `TaskCreated`, `TaskCompleted`, `TeammateIdle` (`teammate_name`, `team_name`) | name | No hook announces that a native team was created, so only teammates seen in these events are counted. |
| Claude Code tasks | `TaskCreated`, `TaskCompleted` | `team_name` + `task_id` | The native task list, not Kilamu execution tasks. Ids restart per task list, so they are scoped by team; this relies on TaskCompleted carrying the same fields as TaskCreated, as the hooks reference states. A completion the Kilamu verification gate blocks (exit 2) is not counted. |
| Compactions | `PostCompact` | | Counted only after Claude Code confirms the compaction. |
| Session starts, resumes, end | `SessionStart` (`source`), `SessionEnd` (`reason`) | | Recorded by Kilamu's existing session hooks. |
| Kilamu hook executions | each Kilamu hook handler | hook id (one per entry in `hooks/hooks.json`) | Only runs that reach Node are observed: a shell gate that exits early (project not initialised, feature off) records nothing. Hooks of other plugins are never observed. |

**Never recorded:** tool inputs, tool outputs, prompts, file contents. A failed call keeps a one-line error summary of at most 160 characters, with secrets redacted.

## How

```
Claude Code hook (async) ─► hooks/telemetry.sh ─► session-telemetry/hook-main.ts
                             │ exits at once unless      │ trust check, config, collector
                             │ .kilamu/.trust-token       ▼
                             ▼                     .kilamu/state/telemetry.db
                       (no Node started)            telemetry_events     ledger, UNIQUE(session_id, dedup_key)
                                                    telemetry_resources  materialized counters per resource
                                                    telemetry_sessions   one row per session
```

- **Async.** The telemetry hook is registered with `async: true`, so Claude Code never waits for it. Synchronous Kilamu hooks (session start, the TaskCompleted verification gate) record their own executions in one attempt with a 2-second lock wait per step, and telemetry errors never change their output or exit code.
- **Deduplication.** Each event has a dedup key built from the platform's correlation id (`tool:<tool_use_id>`, `subagent:start:<agent_id>`, `task:created:<team>:<task_id>`, `expansion:<prompt_id>:<command>`). A second delivery is a no-op. Events without such an id (a hook execution, a teammate going idle) are never deduplicated.
- **One transaction per hook.** A hook's events, with their ledger rows, resource counters and session row, are written together, so they never disagree. Readers (statusline, `kilamu telemetry show`) read the small resource and session tables and never scan the ledger.
- **Out-of-order delivery.** Async hooks can finish in any order. A subagent stop that arrives before its start still ends up completed and counted once.
- **Concurrency.** Many hook processes write at once (SQLite WAL). The async writer waits up to 8 s per lock and retries twice (within the hook's 30 s timeout); a write that still fails is logged as `telemetry.failed` in `.kilamu/logs/`.
- **Durations** are wall time between hook-observed timestamps. Each timestamp is taken when the hook process records the event, after Node start-up (about 0.5 s), so durations carry that jitter. When a subagent's stop was processed before its start, its duration is reported as unknown.

## Session isolation

Every row carries Claude Code's `session_id`. A resumed session that keeps its id continues its counters; a new id starts at zero. Concurrent sessions in one project never share counters. Which session `kilamu telemetry` reports: `--session`, else `KILAMU_SESSION_ID` (exported by the SessionStart hook), else the session the statusline or a hook saw last, else the most recently active one.

## Storage and durability

Telemetry lives in its own database, `.kilamu/state/telemetry.db`, written with `synchronous = OFF`. On the development machine each fsync cost 30–700 ms and a hook paid four of them; without them a hook run takes about 0.65 s of wall time (about 1 s CPU), almost all Node start-up (MEASURED, 2026-11-30). The trade-off: an OS crash or power loss can lose recent telemetry or corrupt the file, which is then quarantined (`telemetry.db.corrupt-<time>`, whether the damage shows on open or on a later write) and replaced by an empty one. Durable execution state stays in `execution.db` with normal crash safety.

**Retention.** At session start (at most once a day), sessions with no activity for `telemetry.retentionDays` (default 30) are deleted, and each session's ledger is capped at 20,000 events. Counters are not affected by the cap; only a re-delivery of a dropped event could then be counted again.

## Commands and settings

```text
kilamu telemetry show [--session <id>] [--json]   counters for one session
kilamu telemetry sessions [--limit N]             sessions with telemetry
kilamu telemetry reset [--session <id>] --yes     delete one session's telemetry
kilamu telemetry prune                            apply the retention policy now
kilamu config set telemetry.enabled false         stop recording (the hook then exits after reading config)
kilamu config set telemetry.retentionDays 7
```

Telemetry is local. Nothing is sent anywhere.

## Cost

In an initialised project every tool call starts one background Node process (about 0.65 s wall, about 1 s CPU, measured as above). It costs no tokens and the session does not wait for it. In other projects the shell gate exits in a few milliseconds without starting Node.
