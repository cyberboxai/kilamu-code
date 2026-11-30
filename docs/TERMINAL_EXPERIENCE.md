# Terminal experience

Kilamu makes its own work and the session's activity visible through four surfaces. All of them read the same data (session telemetry, Kilamu's execution database, the last statusline input), so they never disagree, and none of them calls a model.

| Surface | Where | What |
|---|---|---|
| Statusline HUD | Claude Code's statusline | Model, context, limits, counters, execution: always visible ([HUD.md](HUD.md)) |
| Session banner | Shown by Claude Code when a session starts or resumes | One line (or a short block in verbose) with version, telemetry and execution state |
| Dashboard | `kilamu hud show`, `kilamu hud watch` | The full session overview, in boxed views |
| Activity log | `kilamu hud log`, `kilamu hud log --follow` | Timestamped, structured events: agents, tools, skills, verification, compaction |

## What a plugin can and cannot print

Claude Code owns its terminal. A plugin cannot write arbitrary lines into it while the model works. Kilamu uses the supported channels only:
- **Hook `systemMessage`**, which Claude Code shows to the user. Kilamu uses it once per session, at start or resume, for the banner; never after `/compact` or `/clear`, and never per tool call.
- **The statusline**, refreshed by Claude Code.
- **Output of `kilamu` commands**: what Claude runs (`kilamu verify`, `kilamu report`) and what you run yourself.
- **A second terminal** for live views: `kilamu hud watch` (a refreshing dashboard) and `kilamu hud log --follow` (a streaming log). Run them in a split pane (tmux, your terminal's split, an IDE terminal tab).

Async hooks (the telemetry recorder) produce no visible output by design.

## Session banner

```text
Kilamu Code v0.1.0 · telemetry on · execution "Add authentication": 2/5 verified, 1 running · kilamu hud show
```

In `verbose`:

```text
Kilamu Code v0.1.0 (resumed)
Telemetry on · 12 Kilamu hooks enabled · HUD preset focused
Execution: "Add authentication": 2/5 verified, 1 running
Recovery: 1 interrupted task(s) reconciled: verify before redoing
Dashboard: kilamu hud show · Activity: kilamu hud log
```

In `quiet` it appears only when interrupted tasks were reconciled. It is separate from what the model is told at session start (the skill hint or the execution orientation), which it never changes.

## Dashboard

`kilamu hud show` renders the session overview for the current session (the one this shell runs in, else the last one the statusline saw). Views: `--view full` (default), `analytics` (tool and agent statistics, top tools, success rate, compactions), `verbose` (everything, including the model id and telemetry timestamps). `kilamu hud watch` redraws it every `--interval` seconds (default 2) until Ctrl+C. The box is at least 44 columns wide (up to 100).

```text
╭──────────────────────────── KILAMU CODE ─────────────────────────────╮
│ Version: 0.1.0   Claude Code: v2.1.332                               │
│ Branch: main                                                         │
│ Model: Opus 5.5   Effort: HIGH                                       │
│ Thinking: ON   Fast mode: n/a                                        │
├──────────────────────────────────────────────────────────────────────┤
│ USAGE                                                                │
│ 5h    [████░░░░░░]  36%  reset 2h24m                                 │
│ 7d    n/a                                                            │
│                                                                      │
│ CONTEXT                                                              │
│ [███░░░░░░░] 25%   50K / 200K                                        │
│ Input: 40K   Output: 900   Cache read: 8.0K                          │
│ Cache write: 2.0K   Cache hit: n/a                                   │
├──────────────────────────────────────────────────────────────────────┤
│ CURRENT SESSION                                                      │
│ Duration: 49m   Estimated cost: ~$0.42                               │
│ Tools: 4   Successful: 3   Failed: 1                                 │
│ Skills: 1 used   MCP: 0 server(s), 0 call(s)                         │
│ Subagents: 1 active / 1 spawned   Teammates: 0 seen                  │
│ Kilamu hooks: 4/12 triggered, 6 run(s)                               │
├──────────────────────────────────────────────────────────────────────┤
│ AGENTS                                                               │
│ ● Explore  running 48s                                               │
├──────────────────────────────────────────────────────────────────────┤
│ SYSTEM STATUS: HEALTHY                                               │
│ Claude Code data as of 47s ago                                       │
╰──────────────────────────────────────────────────────────────────────╯
```

(Captured from a real run of the implementation with test hook events.)

Claude Code's fields (model, effort, context, limits, cost) come from the last statusline refresh of that session, so the footer says how old they are; without the HUD installed they show `n/a`. **System status** is computed from observed values only: CRITICAL when context ≥ 90%, a usage window ≥ 95% or the execution failed; WARNING when context ≥ 70%, a usage window ≥ 70%, tasks are blocked or a Kilamu hook failed; HEALTHY otherwise.

## Activity log

```text
$ kilamu hud log
[14:43:51] [SESSION] started (startup)
[14:43:53] [TOOLS] Bash failed: npm test exited 1
[14:43:54] [AGENT] Explore started
[14:43:55] [SKILL] kilamu-code:orchestrate completed

$ kilamu hud log --verbosity verbose
[14:43:51] [SESSION] started (startup)
[14:43:53] [TOOLS] 2 tool calls: Bash 1, Read 1
[14:43:53] [TOOLS] Bash failed: npm test exited 1
[14:43:54] [AGENT] Explore started
[14:43:55] [SKILL] kilamu-code:orchestrate completed
```

(Captured from a real run with test hook events.)

The log covers one session: its telemetry, plus Kilamu's events for the executions that session created or worked on (another session's executions never appear). Quieter verbosities filter in the query, so `--limit` (default 200) counts entries you would actually see.

Tags: `SESSION`, `TOOLS`, `MCP`, `SKILL`, `AGENT`, `TEAM`, `TASK`, `COMPACTION`, `HOOK` (from session telemetry) and `PLANNER`, `VERIFY`, `EXEC` (from Kilamu's own events: plan created, task verified or failed, execution completed). Filter with `--only AGENT,VERIFY`; `--limit N` caps the history; `--follow` streams new entries every second.

Rules the log follows:
- **Structured sources only.** Every line comes from a recorded event; nothing is parsed from other output, and counts in a summary line are only the entries it groups.
- **No floods.** Runs of successful tool calls within 30 seconds become one line ("6 tool calls: Bash 4, Read 2"). A failure is never folded into a summary: it keeps its own line with its (redacted) error.
- **Nothing private.** Tool inputs, outputs and prompts are never recorded, so they cannot appear. Displayed text is redacted for secrets and stripped of terminal control sequences and bidi overrides.
- **Honest labels.** Planner budgets say `(ESTIMATED)`; compaction is reported only after Claude Code confirms it (`PostCompact`).
- **Colour only on a terminal.** Inside a Claude Code tool result there are no ANSI codes; `NO_COLOR` always disables colour.

Verbosity levels are described in [VERBOSITY_CONFIGURATION.md](VERBOSITY_CONFIGURATION.md).

## Execution report

`kilamu report` (the end-of-execution report) adds the session activity measured by telemetry:

```text
Session activity (MEASURED from hooks, session s1):
  tools 42 (1 failed) · skills 2 · MCP servers 1 (6 calls)
  subagents 3 spawned (0 still running) · teammates 0 · Kilamu hooks 6/12
```

A task is reported VERIFIED only by `kilamu verify` evidence, as before.

## Concurrency

Many hook processes write telemetry at the same time; each writes in one SQLite transaction, so nothing interleaves. Live views are single readers that print whole lines, so concurrent agents cannot corrupt the output.
