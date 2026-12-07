"""Session save and resume: a deterministic summary a new session can load instead of the old transcript.

Idea adapted from ecc (save-session and resume-session commands). Kilamu writes under the project's own state
directory, never to user level configuration, and builds the summary from files (git and the evidence ledger),
so no model call is needed. Secrets are redacted. See THIRD_PARTY_NOTICES.md. Off unless ``features.session_save``.

Warning: the summary holds goals, decisions and notes, which can contain prompt text. It stays in the
project's Kilamu data directory, which is git ignored; do not commit or share it without reading it.

Commands (``kilamu-session``):
  save [--name N] [--goal TEXT] [--decision TEXT ...] [--open TEXT ...] [--base REF]
       write state/sessions/<name>.md and .json (same inputs give the same bytes)
  resume [--name N]   print the saved summary and the plan (state/../cache/plan.json) if present, nothing else
Exit codes: 0 ok, 2 usage error (nothing saved), 3 feature off.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import kilamu_common as kc
from compact_output import redact

FLAG = "session_save"
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
MAX_ITEMS = 40          # per list; the rest is counted, not listed
MAX_SUMMARY_CHARS = 8000  # about 2,000 tokens (chars / 4): the resume context budget
MAX_PLAN_CHARS = 12000
WARNING = ("Local Kilamu state: may contain prompt text, goals and notes. Git ignored; "
           "read it before you share it.")


class UsageError(Exception):
    pass


def git(root: Path, *args: str) -> str:
    out = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=False)
    return out.stdout if out.returncode == 0 else ""


def clip(items: list[str]) -> list[str]:
    return items if len(items) <= MAX_ITEMS else items[:MAX_ITEMS] + [f"... and {len(items) - MAX_ITEMS} more"]


def goals(root: Path) -> list[dict[str, Any]]:
    """Goal artifacts and ledgers written by the evidence gate, if any."""
    base = kc.data_dir(root) / "state" / "goals"
    out = []
    for d in sorted(base.glob("*/goal.json")) if base.is_dir() else []:
        try:
            goal = json.loads(d.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        events = []
        ledger = d.parent / "ledger.jsonl"
        for line in ledger.read_text(encoding="utf-8").splitlines() if ledger.is_file() else []:
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if isinstance(ev, dict):
                events.append(ev)
        out.append({"goal": goal, "events": events})
    return out


def collect(root: Path, goal: str | None, decisions: list[str], open_items: list[str], base: str | None) -> dict[str, Any]:
    head = git(root, "rev-parse", "HEAD").strip() or "none"
    branch = git(root, "rev-parse", "--abbrev-ref", "HEAD").strip() or "none"
    changed = sorted({ln[3:].strip() for ln in git(root, "status", "--porcelain").splitlines() if ln.strip()})
    if base:
        if not git(root, "rev-parse", "--verify", f"{base}^{{commit}}").strip():
            raise UsageError(f"unknown base: {base}")
        changed = sorted(set(changed) | {f for f in git(root, "diff", "--name-only", f"{base}...HEAD").splitlines() if f})
    checks: list[str] = []
    pending: list[str] = []
    goal_lines: list[str] = []
    notes: list[str] = []
    for g in goals(root):
        gid, text = g["goal"].get("id", "?"), g["goal"].get("goal", "")
        goal_lines.append(f"{gid}: {text}")
        latest: dict[str, dict[str, Any]] = {}
        for ev in g["events"]:
            if ev.get("event") == "run":
                latest[str(ev.get("criterion"))] = ev
            elif ev.get("event") == "checkpoint":
                notes.append(f"{gid}: {ev.get('note', '')}")
        for c in g["goal"].get("criteria", []):
            ev = latest.get(c.get("id"))
            if ev is None:
                pending.append(f"{gid}/{c.get('id')}: no evidence yet ({c.get('command')})")
                continue
            checks.append(f"{gid}/{c.get('id')}: `{ev.get('command')}` exit {ev.get('exitCode')} at {ev.get('ts')} log {ev.get('logPath')}")
            if ev.get("exitCode") != 0:
                pending.append(f"{gid}/{c.get('id')}: last run failed (exit {ev.get('exitCode')})")
    data = {
        "branch": branch, "head": head,
        "goal": [redact(x) for x in ([goal] if goal else []) + goal_lines],
        "decisions": clip([redact(x) for x in decisions + notes]),
        "changedFiles": clip(changed),
        "checksRun": clip([redact(x) for x in checks]),
        "openItems": clip([redact(x) for x in open_items + pending]),
    }
    return data


def render(data: dict[str, Any]) -> str:
    def section(title: str, items: list[str]) -> list[str]:
        return [f"## {title}", "", *([f"- {i}" for i in items] or ["- none recorded"]), ""]
    lines = ["# Session summary", "", f"> {WARNING}", "", f"Branch `{data['branch']}` at `{data['head']}`.", ""]
    lines += section("Goal", data["goal"]) + section("Decisions", data["decisions"])
    lines += section("Changed files", data["changedFiles"]) + section("Checks run", data["checksRun"])
    lines += section("Open items", data["openItems"])
    text = "\n".join(lines)
    if len(text) > MAX_SUMMARY_CHARS:
        text = text[:MAX_SUMMARY_CHARS].rsplit("\n", 1)[0] + "\n\n[summary truncated at the resume budget]\n"
    return text


def sessions_dir(root: Path) -> Path:
    return kc.state_dir(root, "sessions")


def save(root: Path, name: str | None, **kw: Any) -> Path:
    data = collect(root, kw.get("goal"), kw.get("decisions", []), kw.get("open_items", []), kw.get("base"))
    name = name or f"{re.sub(r'[^A-Za-z0-9._-]', '-', data['branch'])[:40]}-{data['head'][:8]}"
    if not NAME_RE.match(name):
        raise UsageError(f"invalid session name: {name!r}")
    d = sessions_dir(root)
    md = d / f"{name}.md"
    md.write_text(render(data), encoding="utf-8")
    kc.write_json_atomic(d / f"{name}.json", data)
    kc.write_json_atomic(d / "latest.json", {"name": name})
    return md


def resume(root: Path, name: str | None) -> str:
    d = kc.data_dir(root) / "state" / "sessions"
    if name is None:
        try:
            name = json.loads((d / "latest.json").read_text(encoding="utf-8"))["name"]
        except (OSError, ValueError, KeyError, TypeError) as e:
            raise UsageError("no saved session; run kilamu-session save first") from e
    if not isinstance(name, str) or not NAME_RE.match(name) or not (d / f"{name}.md").is_file():
        raise UsageError(f"no saved session named {name!r}")
    out = (d / f"{name}.md").read_text(encoding="utf-8")
    plan = kc.data_dir(root) / "cache" / "plan.json"
    if plan.is_file() and not plan.is_symlink():
        text = redact(plan.read_text(encoding="utf-8", errors="replace"))
        out += "\n## Plan\n\n```json\n" + text[:MAX_PLAN_CHARS] + ("\n[plan truncated]" if len(text) > MAX_PLAN_CHARS else "") + "\n```\n"
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="kilamu-session", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("save")
    s.add_argument("--name"); s.add_argument("--goal"); s.add_argument("--base")
    s.add_argument("--decision", action="append", default=[]); s.add_argument("--open", action="append", default=[])
    r = sub.add_parser("resume"); r.add_argument("--name")
    args = ap.parse_args(argv)
    root = kc.project_root()
    if not kc.flag_enabled(FLAG, root):
        print(kc.disabled_message(FLAG), file=sys.stderr)
        return kc.EXIT_DISABLED
    try:
        if args.cmd == "save":
            path = save(root, args.name, goal=args.goal, decisions=args.decision, open_items=args.open, base=args.base)
            print(f"saved {path}\n{WARNING}")
            return 0
        print(resume(root, args.name))
        return 0
    except UsageError as e:
        print(f"kilamu-session: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
