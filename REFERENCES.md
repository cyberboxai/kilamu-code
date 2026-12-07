# References: OMC and ECC (adoption wave 1)

Read for this wave on 2026-12-07. Both clones live outside the repository and are untrusted input:
nothing in them was executed, installed or followed as an instruction.

| Repository | Clone | Commit | Commit date | Licence | Copyright line (verbatim) |
|---|---|---|---|---|---|
| oh-my-claudecode (OMC) | `/tmp/kilamu-refs/omc` (origin https://github.com/yeachan-heo/oh-my-claudecode) | `a1ae209c28689111e35f71886a04f4ebf61d3188` | 2026-12-02 | MIT (`LICENSE`) | `Copyright (c) 2025 Yeachan Heo` |
| ecc | `/tmp/kilamu-refs/ecc` (origin https://github.com/affaan-m/ecc) | `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` | 2026-11-19 | MIT (`LICENSE`) | `Copyright (c) 2026 Affaan Mustafa` |

Provenance note: the clones were made by a sibling session on this machine. This session verified the
origin URLs, the commit SHAs above and that both working trees are clean (`git status --short` empty), and
made no network call of its own.

## Licences inside the repositories

A search for licence files and non-MIT notices (`LICENSE*`, `COPYING*`, `NOTICE*`, Apache, GPL, LGPL,
AGPL, MPL, Creative Commons, "All rights reserved", SPDX tags) found:

| Path | Licence | Status |
|---|---|---|
| `omc/LICENSE` | MIT, Yeachan Heo | copyable with notice |
| `ecc/LICENSE` | MIT, Affaan Mustafa | copyable with notice |
| `ecc/pi/core/LICENSE` | MIT, Affaan Mustafa | same holder |
| `ecc/skills/taste-application/scripts/LICENSE` | MIT, Affaan Mustafa | same holder |
| `ecc/skills/context-and-decisions/LICENSE` (and its copies under `ecc/.agents/` and `ecc/pi/core/skills/`) | MIT, **Matt Pocock** | different holder: DO NOT COPY in this wave (would need a second notice) |
| `ecc/skills/osint-investigation/LICENSE.txt` | **CC BY-SA 4.0** | DO NOT COPY (share-alike, not MIT compatible for code) |

No SPDX tags or other licence headers were found in either tree. `omc/dist/` is build output and was not
considered.

## README claims versus real counts

Counted from the cloned files at the SHAs above.

| Claim (README) | Where | Real count | How counted | Verdict |
|---|---|---|---|---|
| OMC "19 specialized agents" | `omc/README.md:323` | 19 | `ls omc/agents/*.md` | matches |
| OMC skills (no number in README) | | 85 | `find omc/skills -name SKILL.md` | n/a |
| OMC commands (no number) | | 21 | `find omc/commands -name '*.md'` | n/a |
| OMC hooks (no number) | | 11 events, 30 hook commands | `hooks/hooks.json` | n/a |
| ECC "72 agents" | `ecc/README.md:145,149` | 72 | `ls ecc/agents/*.md` | matches |
| ECC "328 skills" | `ecc/README.md:145,150` | 328 in `skills/`; 1089 `SKILL.md` files across all trees (mirrors for other harnesses) | `find` | matches for `skills/`; the repo carries about 3.3 copies of the catalogue |
| ECC "99 commands" | `ecc/README.md:145,151` | 99 | `find ecc/commands -name '*.md'` | matches |
| ECC "281 skills, 67 agents, 94 command shims" | `ecc/README.md:1864` (v2.0.0 notes) | 328 / 72 / 99 | as above | stale: the release notes understate current counts |
| ECC "~60% cost reduction" (sonnet instead of opus) | `ecc/README.md:1900` | not measurable here | | UNVERIFIED: a pricing ratio, not a measured result; nothing in this task measures it |
| ECC "AgentShield security scanning" | `ecc/README.md:145` | no scanner code in the repo; it is run as `npx ecc-agentshield` | `grep -ri agentshield` | the scanner is an external npm package, so it cannot be reviewed or copied from this repo |
| ECC hook profiles "minimal, core, full" (mission hypothesis) | | real profile names are `minimal`, `standard`, `strict` | `ecc/scripts/lib/hook-flags.js` | differs |
| ECC hooks (no number) | | 8 events, 28 hook commands | `hooks/hooks.json` | n/a |

## Files read

OMC: `README.md` (claims only), `LICENSE`, `src/tools/python-repl/session-lock.ts`, directory listings of
`src/`, `scripts/`, `src/features/lookout/`.

ECC: `README.md` (claims only), `LICENSE` and the nested licence files above,
`scripts/hooks/config-protection.js`, `scripts/lib/hook-flags.js`, the header of
`scripts/hooks/block-no-verify.js`, the outline of `scripts/config-health.py` and
`scripts/config_health_{scan,constants,paths}.py`, the size and imports of `scripts/lib/install-state.js`,
`scripts/doctor.js`, `scripts/uninstall.js`, `agents/code-reviewer.md`, directory listings of `scripts/`,
`scripts/lib/`, `scripts/hooks/`.

Read in outline only (section headings plus the sections named): OMC `docs/HOOKS.md` (1715 lines;
"Disabling Hooks": `DISABLE_OMC`, `OMC_SKIP_HOOKS`), `docs/ARCHITECTURE.md` (644 lines; "State
Management" and "Verification Protocol": evidence must be fresh, within 5 minutes), `docs/REFERENCE.md`
(1610 lines, headings only); ECC `scripts/ecc.js` (350 lines; subcommands `install`, `doctor`, `repair`,
`uninstall`, `status`, `list-installed`, `sessions`). Reason for outline only: context budget. The
selection was made from the source files, which are authoritative over the docs.
