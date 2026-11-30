# Platform Compatibility

| Requirement | Version | Verified |
|---|---|---|
| Claude Code | 2.1.x (developed and tested on 2.1.332) | `claude plugin validate .` passes. `claude --plugin-dir` reports "✔ loaded". A live headless session confirmed SessionStart context injection and `kilamu` on the Bash PATH. |
| Node.js | ≥ 22.18. Needed for native type stripping and unflagged `node:sqlite` with FTS5. | Tested on 22.23.2. The launcher refuses to run on older versions. |
| OS | Linux and macOS. Windows with Git for Windows: Claude Code runs the `sh` launcher and hooks through Git Bash. On Windows, verification commands must be `.exe` programs or `npm`/`npx`, which run through `node` with no shell. Other `.cmd`/`.bat` tools are refused with an explanation. POSIX owner-only file modes are not applied on Windows: files take their folder's ACLs. | CI: Linux and macOS × Node 22/24, Windows × Node 22 (unit, integration and e2e tests; no live Claude Code session on Windows) |
| Tree-sitter | Optional, automatic: downloaded on first `kilamu index` from `registry.npmjs.org` (web-tree-sitter 0.27.2, tree-sitter-typescript 0.23.2, tree-sitter-javascript 0.25.0, tree-sitter-python 0.25.0; about 5.7 MB; pinned SHA-512 and SHA-256). Off: `indexing.treeSitter: "off"`. | Linux (tested); CI on all three OSes |
| git | Optional. Used for checkpoints, reconciliation, fast file listing and the `plan create` note on already-changed owned files (that note needs git 2.18 or later; older git skips it). | 2.43 |
| pdftotext (poppler) | Optional. Used for PDF indexing. | Present |

## Claude Code capabilities used

| Capability | Status | Required? | Without it |
|---|---|---|---|
| Plugin skills, agents, hooks, `bin/` | Stable | Yes | — |
| Agent Teams (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`) | Experimental | No | TEAM plans fall back to SUBAGENT. The fallback is shown as a constraint in `kilamu plan create`. |
| TaskCompleted hook | Teams only | No | The lead runs `kilamu verify` explicitly. |
| Statusline | Stable | No | No HUD; usage reported as UNAVAILABLE |
| Async command hooks (`async: true`) for session telemetry | Stable | No | Without hooks (project not initialised, `telemetry.enabled` false) the HUD shows Claude Code's data only |
| Hook `systemMessage` (session banner) | Stable | No | No banner; everything else unchanged |
| `-p` / headless mode | Stable | — | Teams do not form in `-p` mode (a documented platform limit). Kilamu falls back as above. |

## Experimental features: Kilamu never enables them for you
To opt in to Agent Teams, add this to your own Claude Code settings:
```json
{ "env": { "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1" } }
```
`kilamu doctor` reports whether the flag is set and where it comes from: the environment, user settings or project settings.
