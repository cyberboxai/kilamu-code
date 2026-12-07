# Third-party notices

Kilamu Code contains small, reviewed adaptations of code from the MIT-licensed projects below. Each copied
or closely adapted file starts with a provenance header (source repository, path, commit, copyright holder,
licence, modifications). `scripts/check_notices.py` fails the check suite when a header or a row below is
missing. Selection and review notes: `ADOPTION.md`. Sources: `REFERENCES.md`.

## Files

| Kilamu file | Source repository | Source path | Source commit | Kind | What changed |
|---|---|---|---|---|---|
| `src/adopted/flags.ts` | ecc | `scripts/lib/hook-flags.js` | `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` | adapted | TypeScript; reads `adopted.*` from the Kilamu project config; `KILAMU_*` env names; env may only narrow; off by default; managed-config reader and diagnostic printer dropped |
| `src/adopted/loop-lock.ts` | oh-my-claudecode | `src/tools/python-repl/session-lock.ts` | `a1ae209c28689111e35f71886a04f4ebf61d3188` | adapted | synchronous; one lock per worktree; liveness by `process.kill(pid, 0)` and `/proc/<pid>/stat` (the `ps` and `powershell` subprocesses dropped); owner token, re-entrant acquire, heartbeat TTL, owner-checked release; stale locks broken by atomic rename with a check; no queue or timeout loop |
| `src/adopted/config-protection.ts` | ecc | `scripts/hooks/config-protection.js` | `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` | adapted | TypeScript; a Kilamu adopted check returning ask (deny under strict) instead of exit 2; relative paths resolve against the project root; stdin reader, truncation handling and recovery hints replaced by the fail-open Kilamu hook entry; also reads `notebook_path` |

## Ideas re-implemented (no code was copied)

Kilamu Code re-implements ideas from the two MIT licensed projects below. No source file, and no long
snippet, was copied from either project. The adaptations listed follow an idea closely enough that the
source is recorded here with its licence notice. Commits read: see `docs/adoption/REFERENCES.md`.

| Kilamu module | Idea | Source |
|---|---|---|
| `scripts/evidence_gate.py` | completion only with test, build, lint and typecheck evidence, capped iterations; goal and ledger files without a loop | oh-my-claudecode: ralph, ultragoal (`docs/ARCHITECTURE.md`, `docs/ultragoal.md`) |
| `scripts/preflight.py`, `hooks/preflight.sh` | advisory pre-flight danger scan with severity, evidence and advice per finding | oh-my-claudecode: lookout (`docs/FEATURES.md`) |
| `scripts/loop_lock.py` | one primary loop authority per session | oh-my-claudecode: `docs/REFERENCE.md`, "Goal Workflow UX" |
| `scripts/review_bundle.py` | fresh-context review | ecc: review agents and isolated loop steps (`skills/autonomous-loops/SKILL.md`) |
| `hooks/profile.sh`, `hooks.profile` | hook profiles chosen by configuration | ecc: `scripts/lib/hook-flags.js` (`ECC_HOOK_PROFILE`) |
| `scripts/install_manifest.py` | install-state manifest of written files, doctor, repair and uninstall of managed files only, duplicate install detection | ecc: `scripts/lib/install-state.js`, `scripts/doctor.js`, `scripts/lib/claude-plugin-setup.js` |
| `scripts/config_scan.py` | scan of prompts, agents, hooks, permissions, MCP config and secrets | ecc: `skills/security-scan/SKILL.md` (AgentShield) |
| `scripts/session_save.py` | save a session summary a new session can resume from | ecc: `commands/save-session.md`, `commands/resume-session.md` |

## ecc

Repository: https://github.com/affaan-m/ecc (commit `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`)

```
MIT License

Copyright (c) 2026 Affaan Mustafa

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## oh-my-claudecode

Repository: https://github.com/yeachan-heo/oh-my-claudecode (commit `a1ae209c28689111e35f71886a04f4ebf61d3188`)

```
MIT License

Copyright (c) 2025 Yeachan Heo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
