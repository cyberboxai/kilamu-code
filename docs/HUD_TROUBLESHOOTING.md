# HUD troubleshooting

Start with `kilamu hud diagnostics`. It checks the plugin version, the statusline installation, the HUD and terminal settings, telemetry, which Kilamu hooks have run this session, and whether statusline data was captured, and says what to do for each warning. `kilamu doctor` covers the wider installation.

## The statusline is blank

- **Not installed.** `kilamu hud setup --dry-run`, then `kilamu hud setup` (or `--scope user`). Plugins cannot set the statusline themselves.
- **Another statusline is configured.** Setup refuses to replace it; `--force` replaces it and keeps a backup that `kilamu hud uninstall` restores.
- **Workspace trust not accepted.** Claude Code keeps the statusline blank until you accept the workspace trust dialog (per its statusline documentation; `claude --debug` logs the reason).
- **Hidden temporarily.** Claude Code hides it during the help menu and permission prompts.
- **The command fails.** Run the configured command by hand with a sample payload:
  ```bash
  echo '{"session_id":"t","model":{"display_name":"Opus"},"workspace":{"project_dir":"'"$PWD"'"}}' | ~/.config/kilamu-code/statusline.sh
  ```
  It must exit 0 and print at least `[KILAMU …]`. A missing Node ≥ 22.18 is the usual cause. The shim follows the plugin root recorded at session start. To regenerate it, run `kilamu hud uninstall` and then `kilamu hud setup` (with the same `--scope`): setup leaves an already-installed statusline untouched.

## Counters show `?`

Counters need session telemetry, which runs only in projects where `kilamu init` ran (a `.kilamu/` that came with a repository is never trusted). Then:
- `telemetry.enabled` must be true (`kilamu config get telemetry`).
- The plugin's hooks must be active in that session: they load with the plugin (`claude --plugin-dir …` or an installed plugin) when the session starts. Restart the session after installing.
- A refresh that could not read the telemetry database also shows `?`; the next refresh catches up. `kilamu hud diagnostics` says which of these applies.

## A field shows `?` or `n/a`

A field shows `?` (`n/a` for `5h:`/`7d:`) when Claude Code does not send the value; it is never estimated:
- **`5h:` / `7d:`**: only for claude.ai subscribers, after the first response of the session; each window can be absent on its own. Once a reset time has passed the countdown shows `(now)` until Claude Code sends fresh data.
- **`effort:`**: the model has no effort setting.
- **`ctx:`**: empty before the first response and right after `/compact`.
- **`cache:`**: needs the latest request's token counts (`context_window.current_usage`): absent before the first response and right after `/compact`.
- **Git symbols**: the full probe (`+ ! ? ↑ ↓ = $ ✓`) runs only in the repository of a project where you ran `kilamu init`, and only when the session's directory is inside that project and not inside a nested repository; elsewhere only the branch is shown, because `git status` would run the repository's own configured filters. `branch:n/a` means no repository was found (or git failed).
- **`exec:`**: only while a Kilamu execution exists.

`?` means absent, `0` means zero. `docs/STATUSLINE_DATA_SOURCES.md` lists the source of every value.

## Numbers look wrong

- **Counts are per Claude Code session** (`session_id`). A new session id starts from zero; resuming a session that keeps its id continues its counters. Whether `/clear` keeps the id is Claude Code's decision: the counters follow whatever `session_id` it reports.
- **`🔧` counts tool calls of subagents too**; `🤖` is subagents running now, `SUB` all spawned this session.
- **`HOOK:x/N`**: N is the Kilamu hooks your config enables (read tracking and output compression are opt-in).
- **The cost is Claude Code's own estimate** at list price (`~`), not an invoice; it resets on `/clear`.
- **Durations of subagents** carry about half a second of hook start-up jitter.
- **Counters stop moving while subagents run**: Claude Code pauses its event-driven refreshes then. `hud.refreshIntervalSec` (default 15 s) adds a timer; re-run `kilamu hud setup --force` after changing it.
- **After an OS crash** telemetry can be lost or the file corrupted; it is moved aside (`telemetry.db.corrupt-<time>`) and counting restarts. Execution budgets measured from statusline samples restart too.

## Garbled characters or misaligned lines

Set the glyph mode explicitly: `kilamu config set hud.glyphs ascii` for the statusline and `kilamu config set terminal.glyphs ascii` for `kilamu hud show` and `log` (or `unicode` to keep bars without emoji), per project, or in the user file for every project. `auto` already uses ASCII on `TERM=linux`/`dumb`, non-UTF-8 locales and the legacy Windows console, and avoids emoji in tmux/screen. Colours: `NO_COLOR=1` or `hud.colors false`.

## Lines wrap oddly

The HUD fits each line to `COLUMNS` minus 4 columns by dropping whole fields from the right. If your terminal does not export `COLUMNS` to child processes, nothing is dropped; hide fields you do not need with `hud.show` (docs/HUD.md, Configuration).

## `kilamu hud show` says "no statusline data captured yet"

The dashboard shows Claude Code's fields (model, context, limits) from the last statusline refresh of that session. Install the HUD and let it refresh once. It also picks the session of the shell it runs in; use `--session <id>` (see `kilamu telemetry sessions`) for another one.

## It is slow

Each refresh starts Node (about 0.8 s wall time on the development machine, nearly all start-up; no model calls, no network). Raise `hud.refreshIntervalSec` or set it to 0 (events only), raise `hud.gitTtlSec` in very large repositories, and keep `kilamu hud watch --interval` at a few seconds. The telemetry hook runs in the background and never delays Claude Code.

## Reset and removal

- Clear this session's counters: `kilamu hud reset --yes`.
- Stop recording: `kilamu config set telemetry.enabled false`.
- Remove the statusline and restore the previous one: `kilamu hud uninstall` (same `--scope` as setup).
