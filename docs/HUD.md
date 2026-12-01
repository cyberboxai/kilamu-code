# Kilamu HUD

The Kilamu HUD is a three line statusline for Claude Code. It shows the Kilamu Code version and git state, the session's model, effort, usage limits, context and cost from Claude Code, and, in projects where `kilamu init` ran, real session counters (tools, skills, MCP, subagents, Kilamu hooks). Every value has a documented source ([STATUSLINE_DATA_SOURCES.md](STATUSLINE_DATA_SOURCES.md)); a value that is not available is shown as `?`, never estimated.

## Install

Claude Code has one statusline slot, and plugins cannot set it, so the HUD is installed into your settings by an explicit command:

```bash
kilamu statusline install --scope project --dry-run   # preview the change
kilamu statusline install --scope project             # .claude/settings.local.json
kilamu statusline install --scope user                # ~/.claude/settings.json (every project)
kilamu statusline uninstall --scope project           # restore what was there before
```

If a statusline is already configured, install refuses to replace it unless you pass `--force`. A backup is always kept and `uninstall` restores it. The settings point at a shim in `~/.config/kilamu-code/` that follows plugin updates.

Install also writes `statusLine.refreshInterval` from `hud.refreshIntervalSec` (default 15 s). Claude Code refreshes the statusline after each assistant message, but those refreshes pause while subagents run; the timer keeps the counters live then. Each refresh starts one Node process (about 0.8 s wall time, roughly 1 s CPU, on the development machine), so the default is a compromise. Set it to 0 to rely on Claude Code's events only, then re-run install with `--force`.

## Commands

```text
kilamu hud show [--view full|analytics|verbose]   session dashboard (docs/TERMINAL_EXPERIENCE.md)
kilamu hud watch [--interval S]                   live dashboard for a second terminal
kilamu hud log [--follow] [--verbosity …]         activity log
kilamu hud preset minimal|focused|full [--scope user]
kilamu hud verbosity quiet|normal|verbose|debug [--scope user]
kilamu hud diagnostics                            is the HUD working, and why not
kilamu hud reset --yes                            clear this session's counters
kilamu hud setup | uninstall                      = kilamu statusline install | uninstall
```

The `/kilamu-code:hud` skill maps requests such as "show the Kilamu dashboard", "show active agents" or "switch the HUD to minimal" to these commands.

## Layout

The `focused` (default) and `full` presets always start with these three lines, in this order:

```text
[KILAMU v0.1.0] branch:main +2 !3 ?1 ↑1
Model: Opus 5.5 | effort:high | thinking:on | 5h:[████░░░░]49%(9m) | 7d:[███████░]87%(4d11h) | session:3h46m | ctx:[████░░░░░░]38% 380K/1.0M | ~$19 | cache:99%
🔧235 | fail:2 | SKL:1 | MCP:0 | 🤖0 | SUB:0 | HOOK:3/12
```

1. **Identity and git**: the installed Kilamu Code version (from `.claude-plugin/plugin.json`), the branch and its git symbols, separated by spaces.
2. **Model, limits and session**: model, effort, thinking, the 5 hour and 7 day usage windows (used share and time until reset), session duration, context (used share, used/max tokens), Claude Code's cost estimate and the cache read share.
3. **Activity counters** for this session (initialised projects only), with `TEAM:` added at the end once a teammate was observed.

Below them, while a Kilamu execution exists, a fourth line shows it:

```text
exec:Implement authentication | TASK:2/4 | AGT:1 | blocked:1 | budget:64%
```

**full** adds the latest request's tokens, API time and lines changed, a counters detail row, and the running agents:

```text
in:1.0K | out:2.0K | cache-read:376K | cache-write:3.0K | API:10m | +10/-2
tools 235 (233 ok, 2 failed) | skills 1/1 calls | hooks 40 runs
● Explore 2m
```

**minimal** is one line:

```text
[KILAMU v0.1.0] | Opus 5.5 | ctx:38% | branch:main +2 !3 ?1 ↑1
```

Line 1 separates its fields with spaces; every other line uses ` | `. A value that cannot be obtained is shown as `?` (`n/a` for the usage limits), never estimated. The values above are illustrative. Hide a field with `hud.show` (see Configuration).

### Git symbols

| Symbol | Meaning |
|---|---|
| `+N` | staged files |
| `!N` | modified files, not staged |
| `?N` | untracked entries (a new directory counts once) |
| `↑N` / `↓N` | commits ahead of / behind the upstream |
| `=N` | files with merge conflicts |
| `$N` | stashes |
| `✓` | shown alone: clean working tree, nothing ahead or behind (or no upstream to compare with), no stash |
| `branch:@1a2b3c4` | detached HEAD (short commit) |
| `branch:n/a` | not a git repository |
| `branch:main` (no symbols) | state not measured: an uninitialised project, or the probe failed (for example a timeout in a very large tree) |

Zero counts are hidden. Branch names longer than 24 cells end in `…`. In projects where `kilamu init` has not run, only the branch is shown (see Git and untrusted repositories). With `hud.glyphs` `ascii`, ahead/behind are `^`/`v` and clean is `ok`.

## Reading the counters

| Shown | Meaning |
|---|---|
| `🔧235` (`tools:235`) | Tool calls this session, main thread and subagents, each `tool_use_id` once |
| `fail:2` | Of those, failed calls (red when above zero) |
| `SKL:1` | Skill invocations (Skill tool or slash command), each one counted |
| `MCP:0` | MCP tool calls |
| `🤖0` (`active:0`) | Subagents running now |
| `SUB:0` | Subagents spawned this session |
| `HOOK:3/12` | Distinct Kilamu hooks that fired / Kilamu hooks enabled by your config (12 by default; read tracking and output compression are opt-in). Hooks of other plugins and settings are not observable |
| `TEAM:1/2` | Teammates active / seen (only once a teammate was observed) |
| `TASK:2/4` | Kilamu execution tasks verified / total |
| `AGT:1` | Kilamu execution tasks running now |
| `blocked:1` | Kilamu execution tasks blocked |
| `budget:64%` | Share of the execution's token budget left |

Outside initialised projects (or with `telemetry.enabled` false) the counters show `?`.

Colours: usage bars and their percentage (5h, 7d, ctx) are green below 60%, yellow from 60% to 85%, red above 85%, judged on the percentage shown (85.4% prints `85%` and is yellow). `fail` is red when above zero; the counters are otherwise neutral. `NO_COLOR` turns colours off. `~` marks Claude Code's own cost estimate.

## Configuration

HUD settings are layered: defaults, then your user file `~/.config/kilamu-code/config.json` (applies everywhere, including uninitialised projects), then the project's `.kilamu/config.json`. Each layer is validated; an invalid file makes the HUD fall back to defaults, and `kilamu doctor` reports the error.

```json
{
  "hud": {
    "preset": "focused",
    "glyphs": "auto",
    "colors": true,
    "gitTtlSec": 5,
    "refreshIntervalSec": 15,
    "show": {
      "kilamuVersion": true, "claudeVersion": true, "git": true, "model": true, "effort": true,
      "context": true, "usageLimits": true, "sessionDuration": true, "cost": true, "cacheMetrics": true,
      "toolCalls": true, "skills": true, "mcp": true, "subagents": true, "teams": true, "hooks": true,
      "agents": true, "taskProgress": true
    }
  }
}
```

Per project: `kilamu config set hud.preset full`. The user file accepts only the `hud` section.

- **preset**: `minimal`, `focused` or `full` (see Layout).
- **show**: `false` hides that field. `claudeVersion` no longer affects the statusline (Claude Code's version is not shown).
- **glyphs**: `auto`, `emoji`, `unicode` or `ascii`. `auto` uses ASCII where Unicode is unlikely to render (`TERM=linux` or `dumb`, a non-UTF-8 locale, the legacy Windows console), Unicode without emoji inside tmux/screen (emoji widths differ there and misalign lines), and emoji otherwise.
- **colors**: ANSI colours. `NO_COLOR` (any value) and `FORCE_COLOR=0` always turn them off.
- **gitTtlSec**: how long a git probe is reused (0 probes on every refresh).
- **refreshIntervalSec**: see Install.

## Width

The HUD reads `COLUMNS` (Claude Code's statusline input has no width field) and keeps 4 columns of margin. A line wider than that drops whole fields from its right end; a field is never cut in half (only a first field that alone exceeds the width is shortened with `…`). Emoji count as two cells; `█ ░ ↑ ↓ ✓ …` as one. Without `COLUMNS` nothing is dropped.

## Cost

No model calls, no network. Per refresh: Claude Code's JSON is parsed; git is probed at most once per `gitTtlSec`; in initialised projects the execution and telemetry databases are read. Writes: a usage sample to the expendable `telemetry.db` (throttled; recorded even with `telemetry.enabled` false, because execution budgets use it), and `execution.db`'s last-seen session id when the session changes. A refresh costs about 0.8 s wall on the development machine, almost all Node start-up and TypeScript loading (MEASURED, 2026-11-30). A locked `telemetry.db` is waited on for at most 250 ms (`execution.db` uses its usual 5 s); whatever cannot be read is shown as unavailable for that refresh, and the other segments still render.

## Git and untrusted repositories

`git status` honours the repository's own configuration, including filter drivers that run commands. So the full probe (one `git status --porcelain=v2 --branch --show-stash --untracked-files=normal`, cached `gitTtlSec`) runs only in the repository of a project where you ran `kilamu init`, and only when the session's directory is inside that project and not inside a nested repository. Everywhere else the HUD reads the branch name from `.git/HEAD` without starting git, and shows no git symbols (no `✓` either, since the state was not measured).

Problems: [HUD_TROUBLESHOOTING.md](HUD_TROUBLESHOOTING.md).
