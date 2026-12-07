# Third party notices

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

## oh-my-claudecode

https://github.com/yeachan-heo/oh-my-claudecode

MIT License

Copyright (c) 2025 Yeachan Heo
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

## ecc

https://github.com/affaan-m/ecc

MIT License

Copyright (c) 2026 Affaan Mustafa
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
