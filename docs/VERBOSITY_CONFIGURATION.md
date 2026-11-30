# Verbosity and terminal settings

`terminal.*` settings control the session banner and the activity log (`kilamu hud log`). Like `hud.*`, they are layered: defaults, then the user file `~/.config/kilamu-code/config.json` (every project), then the project's `.kilamu/config.json`.

```bash
kilamu hud verbosity verbose                 # this project
kilamu hud verbosity quiet --scope user      # every project
kilamu config set terminal.timestamps false  # any terminal.* key, per project
```

```json
{
  "terminal": {
    "verbosity": "normal",
    "timestamps": true,
    "colors": true,
    "glyphs": "auto",
    "groupRepeated": true
  }
}
```

## Levels

| Level | Session banner | Activity log shows |
|---|---|---|
| `quiet` | Only when interrupted tasks were reconciled | Session start/end, compaction, plan created, verification results, execution status, Kilamu errors |
| `normal` (default) | One line | Plus tool and MCP failures, skills, subagents start/finish, native tasks, Kilamu task starts, hook failures |
| `verbose` | A short block | Plus successful tool and MCP calls (grouped), teammates going idle |
| `debug` | A short block | Every recorded event, ungrouped, each with its event id (`{t:123}` telemetry, `{k:45}` Kilamu) |

`kilamu hud log --verbosity <level>` overrides the setting for one run. The verbosity and `--only` filters apply before `--limit`, so the limit counts entries that are shown (also in `--json`). Kilamu's own events appear for the executions the session created or worked on; project-wide events without an execution are not part of a session's log.

The banner is independent of `hints.sessionStart`, which only controls the skill hint given to the model. To silence the banner, use `quiet`.

## Other keys

- **timestamps**: prefix log lines with local time `[HH:MM:SS]`.
- **colors**: ANSI colours on a terminal. Output that is not a terminal (a Claude Code tool result, a pipe) never gets colour, and `NO_COLOR` always wins.
- **glyphs**: `auto`, `emoji`, `unicode` or `ascii` for the dashboard and log (see [HUD.md](HUD.md) for detection).
- **groupRepeated**: summarise runs of successful tool calls within 30 s into one line (never in `debug`; failures are never grouped).

There is no switch to turn off redaction: secrets are always redacted, and tool inputs and outputs are never recorded in the first place (failed calls keep only a redacted one-line error summary).
