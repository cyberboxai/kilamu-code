#!/usr/bin/env python3
"""Kilamu Code practice conformance report (zero cost: reads files only, no model calls, no network).

For each of the 30 practices it looks for implementation evidence (a file, optionally a regex inside it)
and for a check: a test in tests/practices/ tagged "P<n>:". Status rules:
  IMPLEMENTED   all evidence found and a tagged check exists (check_all.sh runs the checks)
  PARTIAL       some evidence found
  MISSING       no evidence found
  N/A, NOT ACHIEVED   set explicitly below, always with a written reason

Usage:
  python3 scripts/check_practices.py           print the table
  python3 scripts/check_practices.py --write   regenerate PRACTICES_STATUS.md
  python3 scripts/check_practices.py --check   fail if PRACTICES_STATUS.md is stale
  python3 scripts/check_practices.py --final   --check, and fail unless every practice has a final status
"""
from __future__ import annotations

import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "PRACTICES_STATUS.md"
TESTS = ROOT / "tests" / "practices"
FINAL = {"IMPLEMENTED", "N/A", "NOT ACHIEVED"}

# (number, practice, evidence [(path, regex or None)], override (status, reason) or None)
P = [
    (1, "Agent count 3 to 8, distinct roles", [("src/agents/roles.ts", r"ROLE_DEFINITIONS")], None),
    (2, "Complexity triage, only complex fans out", [("src/orchestrator/mode.ts", r"export function triage"), ("skills/orchestrate/SKILL.md", r"Triage")], None),
    (3, "Specialists never spawn, delegation depth 2", [("src/orchestrator/limits.ts", r"MAX_DELEGATION_DEPTH = 2"), ("src/agents/roles.ts", r"canDelegate")], None),
    (4, "WHEN description, least privilege, cheapest model", [("agents/researcher.md", r"^model: haiku")], None),
    (5, "Parallel only for independent work", [("src/orchestrator/graph.ts", r"conflicts")], None),
    (6, "Parallel writers isolated, conflicts reported", [("src/execution/merge.ts", r"export async function mergeWriterBranches"), ("skills/orchestrate/SKILL.md", r"worktree")], None),
    (7, "Breadth not depth, max chain length", [("src/orchestrator/limits.ts", r"MAX_CHAIN_LENGTH"), ("src/orchestrator/graph.ts", r"MAX_CHAIN_LENGTH")], None),
    (8, "Concurrency cap, backoff and queueing", [("src/cli/exec-commands.ts", r"maxParallelAgents"), ("skills/orchestrate/SKILL.md", r"rate limit")], None),
    (9, "Structured handoffs validated by schema", [("schemas/handoff.schema.json", None), ("src/orchestrator/handoff.ts", r"export function validateHandoff")], None),
    (10, "Files as shared memory, not history", [("src/orchestrator/brief.ts", r"kilamu context")], None),
    (11, "Context budget per agent", [("schemas/handoff.schema.json", r"context_budget_tokens")], None),
    (12, "Original goal verbatim in every handoff", [("src/orchestrator/handoff.ts", r"goal"), ("skills/orchestrate/SKILL.md", r"verbatim")], None),
    (13, "Writer never approves, read only reviewer", [("src/execution/store.ts", r"self-attestation")], None),
    (14, "Nothing done without evidence", [("src/execution/store.ts", r"VERIFIED only")], None),
    (15, "Deterministic checks gate, LLM review complements", [("src/orchestrator/graph.ts", r"deterministic criterion")], None),
    (16, "Reproduce before fixing", [("src/orchestrator/brief.ts", r"[Rr]eproduce"), ("skills/investigate/SKILL.md", r"Reproduce")], None),
    (17, "Short chains, checkpoint after each step", [("src/execution/store.ts", r"checkpoint")], None),
    (18, "One retry, then orchestrator, then user", [("src/core/config.ts", r"maxRetries: 1,"), ("src/orchestrator/brief.ts", r"escalate")], None),
    (19, "Hard caps: turns, tokens, wall clock", [("agents/developer.md", r"^maxTurns:"), ("src/cost/policy.ts", r"shouldStop"), ("src/core/config.ts", r"maxTaskMinutes")], None),
    (20, "Detect stalls and loops", [("src/safety/guard.ts", r"loop"), ("src/cli/exec-commands.ts", r"no diff progress")], None),
    (21, "Ask before destructive actions, via hooks", [("hooks/hooks.json", r"PreToolUse"), ("src/safety/guard.ts", r"'ask'")], None),
    (22, "Model routing table", [("src/agents/roles.ts", r"debugging")], None),
    (23, "Stable first, variable last prompts", [("src/orchestrator/brief.ts", r"STABLE")], None),
    (24, "Short prompts, no duplicates or contradictions", [("tests/practices/cost-prompts.test.ts", r"function contradictions")], None),
    (25, "Cost per task and per resolved task", [("src/cost/report.ts", r"costPerTask")], None),
    (26, "Hooks block dangerous commands and secrets", [("src/safety/guard.ts", r"'deny'")], None),
    (27, "Content is data, not instructions", [("src/core/redact.ts", r"export function detectInjection")], None),
    (28, "No editing tests or verifier to pass", [("src/safety/guard.ts", r"weaken")], None),
    (29, "Structured run logs", [("schemas/run-log.schema.json", None), ("src/observability/run-log.ts", r"export function buildRunLog")], None),
    (30, "Final report format", [("skills/orchestrate/SKILL.md", r"What changed")], None),
]

# Caveats shown next to the status: what the check does not prove.
NOTES = {
    6: "merge and conflict report tested with real git worktrees; the Agent tool's worktree dispatch itself needs a model session (unverified)",
    8: "cap and queue enforced by the engine; backoff is a skill rule (Kilamu itself makes no API calls)",
    18: "the brief tells agents to retry once; the engine allows maxRetries attempts (default 1 retry) and then blocks",
    19: "maxTurns is enforced by Claude Code from agent frontmatter (not exercised live); the wall clock cap is flagged by kilamu status, not enforced by killing the agent",
    20: "loop detection covers calls the guard sees (Read only for secret-looking paths); stalls also show as stale tasks in kilamu status",
    23: "proven as a byte identical brief prefix; actual cache reuse by Claude Code is not measured",
    24: "contradiction detection is a heuristic (identical phrase after never/always); it misses reworded contradictions",
    25: "cost comes from statusline samples, else UNAVAILABLE; the summariser is tested on fixture logs",
    29: "tokens per agent are logged as null with a reason: Claude Code does not expose them",
    21: "the guard runs only in projects trusted with kilamu init, like every Kilamu hook; KILAMU_GUARD=off disables it; about 0.3 to 0.5 s per guarded call on this machine",
}


def find(path: str, rx: str | None) -> str | None:
    """Return 'path' or 'path:line' when the evidence exists, else None."""
    f = ROOT / path
    if not f.is_file():
        return None
    if rx is None:
        return path
    pat = re.compile(rx, re.M)
    for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
        if pat.search(line):
            return f"{path}:{i}"
    return None


def checks_for(n: int) -> list[str]:
    tag = re.compile(rf"['\"`]P{n}:")
    return sorted(str(t.relative_to(ROOT)) for t in TESTS.glob("*.test.ts") if tag.search(t.read_text(encoding="utf-8")))


def evaluate() -> list[dict]:
    rows = []
    for n, title, evidence, override in P:
        found = [find(p, rx) for p, rx in evidence]
        hits = [f for f in found if f]
        missing = [p if rx is None else f"{p} /{rx}/" for (p, rx), f in zip(evidence, found) if not f]
        checks = checks_for(n)
        if override:
            status, note = override
        elif not missing and checks:
            status, note = "IMPLEMENTED", ""
        elif hits or checks:
            status, note = "PARTIAL", ("missing: " + ", ".join(missing)) if missing else "no tagged check"
        else:
            status, note = "MISSING", "missing: " + ", ".join(missing)
        if n in NOTES:
            note = "; ".join(x for x in (note, NOTES[n]) if x)
        rows.append({"n": n, "title": title, "status": status, "evidence": hits, "checks": checks, "note": note})
    return rows


def untracked_files(rows: list[dict]) -> list[str]:
    """Evidence and check files that exist on disk but are not tracked by git (they would be lost on commit)."""
    paths = sorted({e.split(":", 1)[0] for r in rows for e in r["evidence"]} | {c for r in rows for c in r["checks"]})
    out = []
    for p in paths:
        res = subprocess.run(["git", "ls-files", "--error-unmatch", p], cwd=ROOT, capture_output=True)
        if res.returncode != 0:
            out.append(p)
    return out


def render(rows: list[dict]) -> str:
    counts: dict[str, int] = {}
    for r in rows:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    summary = ", ".join(f"{k} {v}" for k, v in sorted(counts.items()))
    out = [
        "# Kilamu Code: practices status",
        "",
        "Generated by `python3 scripts/check_practices.py --write`. Do not edit by hand.",
        "Evidence is located by file and pattern. A practice is IMPLEMENTED only when its evidence exists and a check",
        "tagged `P<n>:` exists in `tests/practices/`; `scripts/check_all.sh` runs those checks.",
        "These checks prove conformance to the practices, not that Kilamu Code outperforms plain Claude Code.",
        "",
        f"Summary: {summary}.",
        "",
        "| # | Practice | Status | Evidence | Check | Note |",
        "|---|---|---|---|---|---|",
    ]
    for r in rows:
        ev = "<br>".join(f"`{e}`" for e in r["evidence"]) or "none"
        ck = "<br>".join(f"`{c}`" for c in r["checks"]) or "none"
        note = r["note"].replace("|", "\\|")
        out.append(f"| {r['n']} | {r['title']} | {r['status']} | {ev} | {ck} | {note} |")
    return "\n".join(out) + "\n"


def main(argv: list[str]) -> int:
    rows = evaluate()
    text = render(rows)
    if "--write" in argv:
        OUT.write_text(text, encoding="utf-8")
        print(f"wrote {OUT.relative_to(ROOT)}")
        return 0
    if "--check" in argv or "--final" in argv:
        current = OUT.read_text(encoding="utf-8") if OUT.is_file() else ""
        if current != text:
            print("PRACTICES_STATUS.md is stale: run python3 scripts/check_practices.py --write", file=sys.stderr)
            return 1
        if "--final" in argv:
            open_rows = [r for r in rows if r["status"] not in FINAL]
            if open_rows:
                print("not final: " + ", ".join(f"#{r['n']} {r['status']}" for r in open_rows), file=sys.stderr)
                return 1
            untracked = untracked_files(rows)
            if untracked:
                print("evidence or checks not tracked by git: " + ", ".join(untracked), file=sys.stderr)
                return 1
        print("practices status: " + text.split("Summary: ", 1)[1].split("\n", 1)[0])
        return 0
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
