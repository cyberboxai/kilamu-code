# Kilamu Code

**The Intelligent Multi-Agent Engineering System for Claude Code.**
*Build More. Waste Less. Engineer Smarter.*

Created by **Wilker Flores**. Version 0.1.0. MIT licensed.

> Kilamu Code is an independent, open-source plugin for Claude Code. It is not an Anthropic product and is not endorsed by Anthropic.

Kilamu Code turns Claude Code into a coordinated engineering environment. You describe an objective in plain language. Kilamu then:

1. plans the objective as a task graph with explicit acceptance criteria;
2. chooses whether the work runs in the main session, in parallel subagents, or in a native Agent Team, and explains why;
3. gives each agent only the context it needs;
4. keeps durable task state that survives interruptions;
5. marks work as done only when a verification engine has proven it.

The guiding metric is **verified engineering output per token**. More agents and more activity are not the goal.

## What makes it different

| | Plain prompting | Kilamu Code |
|---|---|---|
| "Done" | The agent says so | `kilamu verify` ran the criteria and stored evidence. The CLI never sets VERIFIED any other way. (An agent with file access could still edit the local SQLite file directly; Kilamu prevents accidental or casual false completion, not tampering by someone with full access.) |
| Parallelism | Ad hoc, or always-on teams | Deterministic SINGLE / SUBAGENT / TEAM selection, with a written rationale and file-ownership conflict control |
| Context | Read files until it fits | Incremental local index (symbols, graph, FTS5) plus ranked context packs under a token budget |
| Long logs | Pasted into context | Compressed to failures with line ranges; the full log is kept as an artifact |
| Interruptions | Start over | Durable SQLite state; interrupted tasks are reconciled and verified before anything is redone |
| Metrics | Guesswork | Every number is labelled MEASURED, ESTIMATED or UNAVAILABLE |

## Requirements

- Claude Code 2.1.x (developed against 2.1.332)
- **Node.js ≥ 22.18**. Kilamu runs its TypeScript directly through Node's type stripping and uses the built-in `node:sqlite`. There is no build step and there are no runtime dependencies.
- **Tree-sitter (optional, automatic).** The first indexing run in a project with TS/JS or Python files downloads the pinned Tree-sitter runtime and grammars (about 5.7 MB, integrity-checked) from `registry.npmjs.org`, for exact declarations and calls. They run inside the `kilamu` process; see [`SECURITY.md`](SECURITY.md). Offline, or with `kilamu config set indexing.treeSitter off` (per project) or `KILAMU_TREESITTER=off` (everywhere), Kilamu uses its heuristic parsers.
- Optional: `git` (used for checkpoints and reconciliation), `pdftotext` (for PDF indexing), and Agent Teams (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, experimental and something you opt into yourself).

## Install

From a clone or a local path:

```bash
claude --plugin-dir /path/to/kilamu-code          # try it for one session
```

From a git repository that hosts this marketplace (`.claude-plugin/marketplace.json`):

```bash
claude plugin marketplace add cyberboxai/kilamu-code
claude plugin install kilamu-code@kilamu-code-marketplace
```

Then, inside a project:

```text
/kilamu-code:setup          # user-invoked only (it creates local state), or run `kilamu init` yourself
```

This runs `kilamu doctor` and `kilamu init`. `init` creates `.kilamu/`, which carries its own `.gitignore` so it is never committed. Kilamu never edits your project files, your `.gitignore` or your Claude Code settings during setup.

## Kilamu HUD

A statusline that shows what the session is doing, plus a dashboard and an activity log. Every value comes from Claude Code's statusline input, git, Kilamu's local session telemetry or its execution database; a value that is not available is hidden or shown as `n/a`, never estimated.

```bash
kilamu hud setup --dry-run      # preview (same as kilamu statusline install)
kilamu hud setup                # project scope; --scope user for every project
kilamu hud uninstall            # restores what was there before
```

Setup refuses to replace an existing statusline unless you pass `--force`, and always keeps a backup. The statusline runs an update-safe shim in `~/.config/kilamu-code/`.

**Statusline** (`focused` preset, rendered by the implementation from the `normal` test fixture; counters appear in projects where `kilamu init` ran):

```text
[KILAMU v0.1.0] branch:main +2 !3 ?1 ↑1
Model: Opus 5.5 | effort:high | thinking:on | 5h:[████░░░░]49%(9m) | 7d:[███████░]87%(4d11h) | session:3h46m | ctx:[████░░░░░░]38% 380K/1.0M | ~$19 | cache:99%
🔧235 | fail:2 | SKL:1 | MCP:0 | 🤖0 | SUB:0 | HOOK:3/12
```

A value that is not available shows `?` (`n/a` for the usage limits), never an estimate. Lines too wide for the terminal drop whole fields from the right. While a Kilamu execution exists a fourth line shows it (`exec: | TASK: | AGT: | blocked: | budget:`). `minimal`: `[KILAMU v0.1.0] | Opus 5.5 | ctx:38% | branch:main +2 !3 ?1 ↑1`. `full` adds token, counter and agent detail. Switch with `kilamu hud preset minimal|focused|full [--scope user]`.

| Shown | Meaning |
|---|---|
| `[KILAMU v…]` | Installed Kilamu Code version |
| `branch:` `+` `!` `?` `↑` `↓` `=` `$` `✓` | Branch, then staged, modified, untracked, ahead, behind, conflicted, stashed; `✓` when clean and in sync (legend in [docs/HUD.md](docs/HUD.md#git-symbols)) |
| `effort:` `thinking:` | Claude Code's reasoning effort and extended thinking |
| `5h:` `7d:` | Share of your usage window consumed, and time to reset (claude.ai subscribers only) |
| `ctx:` | Context window used, tokens used / window size |
| `~$` | Claude Code's own cost estimate (not an invoice) |
| `cache:` | Cache read tokens / total input tokens of the latest request |
| `🔧` `fail:` | Tool calls this session (main thread and subagents), and failures |
| `SKL:` `MCP:` | Skill invocations, MCP tool calls |
| `🤖` `SUB:` | Subagents running now, subagents spawned this session |
| `HOOK:` | Distinct Kilamu hooks that fired / enabled |
| `TEAM:` | Teammates active / seen (Agent Teams) |
| `exec:` `TASK:` `AGT:` | Active Kilamu execution, verified / total tasks, Kilamu tasks running |

Sources for every field: [docs/STATUSLINE_DATA_SOURCES.md](docs/STATUSLINE_DATA_SOURCES.md).

**Dashboard**: `kilamu hud show` (`--view analytics|verbose`; `kilamu hud watch` keeps it live in a second terminal):

```text
╭──────────────────────────── KILAMU CODE ─────────────────────────────╮
│ Version: 0.1.0   Claude Code: v2.1.332                               │
│ Model: Opus 5.5   Effort: HIGH                                       │
├──────────────────────────────────────────────────────────────────────┤
│ USAGE                                                                │
│ 5h    [████░░░░░░]  36%  reset 2h24m                                 │
│ 7d    [████████░░]  81%  reset 2d10h                                 │
│ CONTEXT                                                              │
│ [███░░░░░░░] 25%   50K / 200K                                        │
├──────────────────────────────────────────────────────────────────────┤
│ CURRENT SESSION                                                      │
│ Tools: 4   Successful: 3   Failed: 1                                 │
│ Subagents: 1 active / 1 spawned   Teammates: 0 seen                  │
├──────────────────────────────────────────────────────────────────────┤
│ SYSTEM STATUS: WARNING  (7d usage 81%)                               │
╰──────────────────────────────────────────────────────────────────────╯
```
(abridged, same session as the statusline above; the full view is in [docs/TERMINAL_EXPERIENCE.md](docs/TERMINAL_EXPERIENCE.md))

**Activity log**: `kilamu hud log` (`--follow`, `--verbosity quiet|normal|verbose|debug`):

```text
[14:43:51] [SESSION] started (startup)
[14:43:53] [TOOLS] Bash failed: npm test exited 1
[14:43:54] [AGENT] Explore started
[14:43:55] [SKILL] kilamu-code:orchestrate completed
```

At session start Kilamu sends a one-line banner through Claude Code's hook `systemMessage` (`kilamu hud verbosity quiet` silences it, except for recovery notices). `/kilamu-code:hud <request>` takes plain language too: "show the Kilamu dashboard", "show active agents", "switch the HUD to minimal".

**Configuration.** `hud.*` and `terminal.*` settings, per project (`kilamu config set hud.preset full`) or for every project in `~/.config/kilamu-code/config.json`. See [docs/HUD.md](docs/HUD.md) and [docs/VERBOSITY_CONFIGURATION.md](docs/VERBOSITY_CONFIGURATION.md).

**Accuracy limits.** Counters come from Claude Code hooks in initialised projects and count only what was observed: configured (unused) MCP servers, skills that were never invoked, native team creation and other plugins' hooks are not observable, so they are not shown. Usage windows exist only for subscribers. Claude Code's fields in the dashboard are as of the last statusline refresh. Telemetry stays local and never contains tool inputs or outputs, except a redacted one-line error summary for failed calls. Sources of every value: [docs/STATUSLINE_DATA_SOURCES.md](docs/STATUSLINE_DATA_SOURCES.md); how counting works: [docs/SESSION_TELEMETRY.md](docs/SESSION_TELEMETRY.md); problems: [docs/HUD_TROUBLESHOOTING.md](docs/HUD_TROUBLESHOOTING.md).

**Platforms.** Linux and macOS; Windows through Git Bash (as Claude Code runs hooks there), with ASCII glyphs on the legacy console. Terminal multiplexers are supported (no emoji inside tmux/screen by default). Requires Node ≥ 22.18. Each statusline refresh starts a Node process (about 0.8 s wall time on the development machine); no model calls and no network.

## Use

Talk to Claude normally; the safety guard works without any command. Start a Kilamu workflow yourself when you want one:

- `/kilamu-code:orchestrate Implement JWT authentication with refresh tokens, migrations and tests`
- `/kilamu-code:understand-codebase What is affected if I change customer_id?`
- `/kilamu-code:investigate Why does the checkout test fail?`
- `/kilamu-code:review security`
- `/kilamu-code:resume`

Skills are user-invoked only: Claude does not start them on its own, so their descriptions cost no context in sessions that do not use them. In a 70-trial benchmark the model never chose a Kilamu skill on its own (0 of 35 sessions). `kilamu config set hints.sessionStart true` lets Claude suggest these commands to you. The `kilamu` CLI is on Claude's Bash PATH while the plugin is enabled, and you can run it yourself. Use `kilamu help`, and add `--json` to any command for machine-readable output.

```text
kilamu status            current execution, task states, budget
kilamu next              ready tasks with agent briefs
kilamu verify T3         run T3's acceptance criteria and record evidence
kilamu impact customer_id
kilamu context "how are sessions stored" --budget 4000 --content
npm test 2>&1 | kilamu compress --source "npm test"
kilamu report            final verification table and cost metrics
```

## Architecture

The model plans and the engine decides. The full picture is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

```
skills/ agents/ hooks/  ──Bash──►  kilamu CLI  ──►  orchestrator · execution · verification
(markdown, no code)                                 knowledge · context · memory · cost
                                                    tools · observability
                                                    └─► .kilamu/state/execution.db (SQLite, WAL)
```

## Documentation

| Doc | Topic |
|---|---|
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Modules, boundaries, data flow |
| [PLATFORM_RESEARCH](docs/PLATFORM_RESEARCH.md) · [PLATFORM_COMPATIBILITY](docs/PLATFORM_COMPATIBILITY.md) | Claude Code capabilities and limits |
| [ORCHESTRATION](docs/ORCHESTRATION.md) | Planning, mode selection, scheduling |
| [CONTEXT_ENGINE](docs/CONTEXT_ENGINE.md) · [KNOWLEDGE_GRAPH](docs/KNOWLEDGE_GRAPH.md) · [MEMORY](docs/MEMORY.md) | Context, index, memory |
| [COST_ENGINE](docs/COST_ENGINE.md) | Metrics, budgets, benchmark method |
| [HUD](docs/HUD.md) · [TERMINAL_EXPERIENCE](docs/TERMINAL_EXPERIENCE.md) · [VERBOSITY_CONFIGURATION](docs/VERBOSITY_CONFIGURATION.md) | Statusline, dashboard, activity log, settings |
| [SESSION_TELEMETRY](docs/SESSION_TELEMETRY.md) · [STATUSLINE_DATA_SOURCES](docs/STATUSLINE_DATA_SOURCES.md) · [HUD_TROUBLESHOOTING](docs/HUD_TROUBLESHOOTING.md) | What is measured, from where, and fixing problems |
| [PERSISTENCE](docs/PERSISTENCE.md) | Schema, recovery, migrations |
| [SECURITY](SECURITY.md) · [TESTING](docs/TESTING.md) | Threat model; test strategy |
| [TECHNICAL_DECISIONS](docs/TECHNICAL_DECISIONS.md) · [RISK_REGISTER](docs/RISK_REGISTER.md) · [KNOWN_ISSUES](KNOWN_ISSUES.md) | ADRs, risks, limitations |
| [ROADMAP](ROADMAP.md) · [CHANGELOG](CHANGELOG.md) · [CONTRIBUTING](CONTRIBUTING.md) | Project |

## Honest status

Version 0.1.0 is a functional MVP. [`PROGRESS.md`](PROGRESS.md) classifies every feature as implemented and verified, implemented but not fully verified, partial, planned, or blocked. Two limits matter in particular:

- Code parsing uses Tree-sitter for TS/JS and Python (downloaded on first use), and heuristic regex and line scanners for everything else.
- Per-agent token usage is not exposed by Claude Code, so Kilamu reports it as UNAVAILABLE.

**Kilamu does not claim to save cost or tokens.** Its value is engineering discipline: tracked tasks, completion only after `kilamu verify` proves it, impact analysis across layers, and recovery after interruptions. Those cost tokens. In a 70-trial A/B run against plain Claude Code (7 tasks × 5 runs, Sonnet), correctness was equal (35/35 each), Kilamu cost **+6.9%** more, and the model never invoked it on its own. Since then, a session-start hint makes the model use it (one probe: +14% cost on that task). Method, results and caveats are in [`docs/COST_ENGINE.md`](docs/COST_ENGINE.md).

## Development

```bash
npm install          # dev tooling only: typescript, vitest, @types/node
npm run typecheck
npm test
claude plugin validate .
```

See [CONTRIBUTING.md](CONTRIBUTING.md).
