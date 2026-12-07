# References: oh-my-claudecode and ecc

Both projects were read for ideas only. Nothing was installed and no file was copied.
They were cloned once (Phase 0, 2026-12-07) with `git clone --depth 1` into `/tmp/kilamu-refs/`,
outside the repository. After that clone no script, test or check in this work uses the network.

| Project | URL | Commit read | Commit date | Licence (verified in `LICENSE`) |
|---|---|---|---|---|
| oh-my-claudecode (OMC) | https://github.com/yeachan-heo/oh-my-claudecode | `a1ae209c28689111e35f71886a04f4ebf61d3188` | 2026-12-02 | MIT, "Copyright (c) 2025 Yeachan Heo" |
| ecc (ECC) | https://github.com/affaan-m/ecc | `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` | 2026-11-19 | MIT, "Copyright (c) 2026 Affaan Mustafa" |

## Files read (targeted sections only, sha256 prefix at the commit above)

OMC:
- `docs/HOOKS.md` (5731d466fdc1): disabling hooks, the opt-in five-hour guard, denial counter, git guardrails.
- `docs/ARCHITECTURE.md` (14f18157fb71): ralph, team pipeline, state management, control plane versus data plane.
- `docs/REFERENCE.md` (719798b23717): `OMC_STATE_DIR`, git handling of `.omc/`, "one primary loop authority per session", named profiles needing Linux `flock`.
- `docs/FEATURES.md` (e301a436d5a3): the `lookout` pre-flight danger scan.
- `docs/ultragoal.md` (50467f291300): goal, ledger and checkpoint artifacts without a loop.

ECC:
- `scripts/ecc.js` (0031d5a40aad): command table only (install, doctor, repair, uninstall, list-installed, sessions).
- `scripts/lib/hook-flags.js` (8eb6e1692c21): function names and the profile set only.
- `scripts/lib/install-state.js` (f7e4ccb87134): the install-state operation fields.
- `scripts/lib/install-lifecycle.js` (937a82ae9aef): grep only, for drift and hashing.
- `scripts/doctor.js` (4ec5a1c7fe91): usage text.
- `scripts/lib/claude-plugin-setup.js` (694ab90a7398): grep only, for duplicate install detection.
- `scripts/config_health_scan.py` (0113ca093774): header only.
- `commands/save-session.md` (a9488a8819d6), `skills/security-scan/SKILL.md` (74bc3006fb15), `skills/context-budget/SKILL.md` (793d51ac6639), `skills/continuous-learning-v2/SKILL.md` (b4d5f321543b), `skills/autonomous-loops/SKILL.md` (8ea5ee2cab40), `agents/code-reviewer.md` (9dd23be23d65): headers only.
- `TROUBLESHOOTING.md`: the `ECC_HOOK_PROFILE` note.

## README claims checked by counting files

Counted at the commits above. "Agents" are `agents/*.md`, "skills" are `skills/*/SKILL.md`, "commands" are
`commands/*.md` (ECC) or files in `commands/` (OMC), hooks are entries in `hooks/hooks.json`.

| Project | README claim | Counted | Verdict |
|---|---|---|---|
| OMC | "19 specialized agents" (README.md:323) | 19 files in `agents/` | matches |
| OMC | no skill count stated | 85 `skills/*/SKILL.md` | not a claim |
| OMC | no command count stated | 21 files in `commands/` | not a claim |
| OMC | no hook count stated | 11 events, 30 hook commands in `hooks/hooks.json` | not a claim |
| OMC | "Smart model routing saves 30-50% on tokens" (README.md:292) | not countable | UNVERIFIED, no measurement in this work |
| OMC | "faster, cheaper, simpler, and more powerful" (README.md:15) | not countable | UNVERIFIED |
| ECC | "72 agents" (README.md:145, 149) | 72 `agents/*.md` | matches |
| ECC | "328 skills" (README.md:145) | 328 `skills/*/SKILL.md` | matches |
| ECC | "99 legacy command shims" and "99 commands" (README.md:145, 151) | 99 `commands/*.md`; `legacy-command-shims/` holds 2 entries | count matches `commands/`; the "shims" label does not match the `legacy-command-shims/` directory |
| ECC | hooks: "Runtime", no number | 8 events, 28 hook commands in `hooks/hooks.json` | not a claim |
| ECC | GitHub stars badge (README.md:49) | not checked | UNVERIFIED: would need network after Phase 0 |

## Differences between the mission brief and the sources

- ECC hook profiles are `minimal`, `standard` and `strict` (`ECC_HOOK_PROFILE`, default `standard`), not
  `minimal`, `core` and `full`. Kilamu uses the brief's names `minimal`, `core`, `full` plus `none`.
- ECC's configuration scan (`security-scan` skill) runs the external AgentShield tool. Kilamu's scanner is a
  local stdlib script instead, because the brief forbids network and external tools.
- ECC's `save-session` writes to `~/.claude/session-data/`. Kilamu writes under the project's `.kilamu/state/`
  only, because writes to `~/.claude` are forbidden here.
- ECC's `code-reviewer` agent has `Bash`, so it is not strictly read only. Kilamu's fresh review keeps the
  reviewer on a prepared bundle and validates the verdict file.
- OMC's `lookout` scans a briefing and the workspace; Kilamu's pre-flight scan also runs on each planned
  Bash command through a PreToolUse hook, advisory unless configured otherwise.
- OMC's named profiles need Linux `flock`. Kilamu's loop lock uses exclusive file creation, which is portable.
