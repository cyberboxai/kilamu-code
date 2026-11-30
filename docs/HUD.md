# Kilamu HUD

The Kilamu HUD is a statusline for Claude Code. It shows the session's model, effort, context and usage limits from Claude Code, git state, and, in projects where `kilamu init` ran, real session counters (tools, skills, MCP, subagents, teammates, Kilamu hooks) and the active Kilamu execution. Every value has a documented source ([STATUSLINE_DATA_SOURCES.md](STATUSLINE_DATA_SOURCES.md)); a value that is not available is hidden, never estimated.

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

## Presets

**minimal**: one line.

```text
[KILAMU v0.1.0] | Opus 5.5 | ctx:25% | branch:main
```

**focused** (default):

```text
[KILAMU v0.1.0] | branch:perf/ab-bench-v2 | CC v2.1.332
Model: Opus 5.5 | effort:high | thinking:on
5h:[███░░░░░]36%(2h25m) | 7d:[████████]100%(2d11h)
session:8h14m | ctx:[███░░░░░░░]25% 50K/200K | ~$0.42 | cache:91%
🔧213 | fail:6 | SKL:4 | MCP:3 | 🤖1 | SUB:5 | HOOK:8/12
exec:Implement authentication | TASK:2/4 | AGT:1 | blocked:1 | budget:64%
```

**full**: focused plus the latest request's tokens, API time and lines changed, a counters detail line, and the running agents. Missing values show as `n/a` here instead of being hidden.

```text
in:36K | out:3.0K | cache-read:12K | cache-write:2.0K | API:3m | +120/-30
tools 213 (207 ok, 6 failed) | skills 4/9 calls | MCP 3 srv 18 calls 1 err | hooks 34 runs
● Explore 2m | ● T3:developer
```

Lines appear only when they have content: no `5h`/`7d` line without rate-limit data (claude.ai subscribers only), no counters line outside initialised projects, no `exec` line without an active execution. The examples show illustrative values.

## Reading the counters

| Shown | Meaning |
|---|---|
| `🔧213` (`tools:213`) | Tool calls this session, main thread and subagents, each `tool_use_id` once |
| `fail:6` | Of those, failed calls (shown only when there are any) |
| `SKL:4` | Distinct skills used (Skill tool or slash command) |
| `MCP:3` | Distinct MCP servers actually called |
| `🤖1` (`active:1`) | Subagents running now |
| `SUB:5` | Subagents spawned this session |
| `TEAM:1/2` | Teammates active / seen (only once a teammate was observed) |
| `HOOK:8/12` | Distinct Kilamu hooks that ran / enabled by your config (12 by default; read tracking and output compression are opt-in) |
| `TASK:2/4` | Kilamu execution tasks verified / total |
| `AGT:1` | Kilamu execution tasks running now |
| `budget:64%` | Share of the execution's token budget left |

Colours: green for healthy, amber from 70% (context from 70%, red from 85%), red from 90%. `~` marks Claude Code's own cost estimate.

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

- **preset**: `minimal`, `focused` or `full`.
- **glyphs**: `auto`, `emoji`, `unicode` or `ascii`. `auto` uses ASCII where Unicode is unlikely to render (`TERM=linux` or `dumb`, a non-UTF-8 locale, the legacy Windows console), Unicode without emoji inside tmux/screen (emoji widths differ there and misalign lines), and emoji otherwise.
- **colors**: ANSI colours. `NO_COLOR` (any value) and `FORCE_COLOR=0` always turn them off.
- **gitTtlSec**: how long a git probe is reused (0 probes on every refresh).
- **refreshIntervalSec**: see Install.

## Width

The HUD reads `COLUMNS` (Claude Code's statusline input has no width field) and keeps 4 columns of margin. Lines wrap at the `|` separators; a single segment wider than the terminal is cut with `…`. Without `COLUMNS` lines are not wrapped.

## Cost

No model calls, no network. Per refresh: Claude Code's JSON is parsed; git is probed at most once per `gitTtlSec`; in initialised projects the execution and telemetry databases are read. Writes: a usage sample to the expendable `telemetry.db` (throttled; recorded even with `telemetry.enabled` false, because execution budgets use it), and `execution.db`'s last-seen session id when the session changes. A refresh costs about 0.8 s wall on the development machine, almost all Node start-up and TypeScript loading (MEASURED, 2026-11-30). A locked `telemetry.db` is waited on for at most 250 ms (`execution.db` uses its usual 5 s); whatever cannot be read is shown as unavailable for that refresh, and the other segments still render.

## Git and untrusted repositories

`git status` honours the repository's own configuration, including filter drivers that run commands. So the full probe (one `git status --porcelain=v2 --branch --untracked-files=no`, cached `gitTtlSec`, untracked files not scanned) runs only in the repository of a project where you ran `kilamu init`, and only when the session's directory is inside that project and not inside a nested repository. Everywhere else the HUD reads the branch name from `.git/HEAD` without starting git, and shows no changed-file or ahead/behind counts.

Problems: [HUD_TROUBLESHOOTING.md](HUD_TROUBLESHOOTING.md).
