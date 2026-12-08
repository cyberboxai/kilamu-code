"""Evidence gate: a goal is done only when a file ledger holds passing evidence for every acceptance criterion.

Idea adapted (no code was copied) from oh-my-claudecode (ralph: no completion without test, build, lint and typecheck evidence,
with capped iterations; ultragoal: goal, checkpoints and ledger as files, without starting a loop). See
THIRD_PARTY_NOTICES.md. Standard library only, no model, no network. Off unless ``features.evidence_gate``.

Layout under ``<data dir>/state/goals/<goal id>/``:
  goal.json      goal text, criteria (id, kind, command), run cap
  ledger.jsonl   append-only events: run (command, exit code, timestamp, log path, log sha256), checkpoint, done
  logs/          one log file per run

Commands (``kilamu-evidence``):
  init <goal> --goal TEXT --criterion ID[:KIND]=COMMAND ...   write the goal artifact
  run <goal> <criterion>                                      run the criterion's command once and record it
  checkpoint <goal> --note TEXT                               record a checkpoint
  gate <goal>                                                 exit 0 only if every criterion's latest run passed
  report <goal> [--json]                                      status per criterion, "done" read from the ledger
Exit codes: 0 ok, 1 gate refused, 2 usage error, 3 feature off, 4 run cap reached.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import kilamu_common as kc
from compact_output import redact

FLAG = "evidence_gate"
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
KINDS = ("test", "build", "lint", "typecheck", "other")
EXIT_REFUSED, EXIT_USAGE, EXIT_CAP = 1, 2, 4


class UsageError(Exception):
    pass


def _check_id(value: str, what: str) -> str:
    if not ID_RE.match(value):
        raise UsageError(f"invalid {what} id: {value!r} (letters, digits, '.', '_', '-'; at most 64)")
    return value


def goal_dir(root: Path, goal: str) -> Path:
    return kc.state_dir(root, "goals", _check_id(goal, "goal"))


def parse_criterion(spec: str) -> dict[str, str]:
    """``ID[:KIND]=COMMAND`` → {id, kind, command}. The command is split with shlex and never run in a shell."""
    head, sep, command = spec.partition("=")
    if not sep or not command.strip():
        raise UsageError(f"criterion needs ID[:KIND]=COMMAND: {spec!r}")
    cid, _, kind = head.partition(":")
    kind = kind or "other"
    if kind not in KINDS:
        raise UsageError(f"criterion kind must be one of {', '.join(KINDS)}: {kind!r}")
    try:
        if not shlex.split(command):
            raise ValueError("empty")
    except ValueError as e:
        raise UsageError(f"criterion command cannot be parsed: {e}") from e
    return {"id": _check_id(cid, "criterion"), "kind": kind, "command": command.strip()}


def load_goal(root: Path, goal: str) -> dict[str, Any]:
    path = goal_dir(root, goal) / "goal.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise UsageError(f"no readable goal {goal!r}: run init first ({e.__class__.__name__})") from e
    return data


def read_ledger(root: Path, goal: str) -> list[dict[str, Any]]:
    path = goal_dir(root, goal) / "ledger.jsonl"
    events: list[dict[str, Any]] = []
    if not path.is_file():
        return events
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            ev = json.loads(line)
        except ValueError:
            continue  # a torn line is ignored, never counted as evidence
        if isinstance(ev, dict):
            events.append(ev)
    return events


def append(root: Path, goal: str, event: dict[str, Any]) -> None:
    with open(goal_dir(root, goal) / "ledger.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(event, sort_keys=True) + "\n")


def cmd_init(root: Path, goal: str, text: str, specs: list[str]) -> dict[str, Any]:
    criteria = [parse_criterion(s) for s in specs]
    if not criteria:
        raise UsageError("a goal needs at least one --criterion")
    ids = [c["id"] for c in criteria]
    if len(set(ids)) != len(ids):
        raise UsageError("criterion ids must be unique")
    d = goal_dir(root, goal)
    if (d / "goal.json").exists():
        raise UsageError(f"goal {goal!r} already exists; criteria are fixed once written")
    data = {"id": goal, "goal": redact(text), "criteria": criteria,
            "maxRuns": kc.policy("evidenceMaxRuns", root), "createdAt": kc.utc_now()}
    kc.write_json_atomic(d / "goal.json", data)
    append(root, goal, {"event": "init", "ts": data["createdAt"], "criteria": ids})
    return data


def runs_for(events: list[dict[str, Any]], cid: str) -> list[dict[str, Any]]:
    return [e for e in events if e.get("event") == "run" and e.get("criterion") == cid]


def cmd_run(root: Path, goal: str, cid: str, timeout: float | None = None) -> tuple[int, dict[str, Any]]:
    data = load_goal(root, goal)
    crit = next((c for c in data["criteria"] if c["id"] == cid), None)
    if crit is None:
        raise UsageError(f"goal {goal!r} has no criterion {cid!r}")
    done = runs_for(read_ledger(root, goal), cid)
    cap = int(data.get("maxRuns") or kc.DEFAULT_POLICIES["evidenceMaxRuns"])
    if len(done) >= cap:
        return EXIT_CAP, {"criterion": cid, "error": f"run cap reached ({len(done)}/{cap}); a human decides what happens next"}
    n = len(done) + 1
    logs = goal_dir(root, goal) / "logs"
    logs.mkdir(exist_ok=True)
    log = logs / f"{cid}-{n}.log"
    start = time.monotonic()
    try:
        proc = subprocess.run(shlex.split(crit["command"]), cwd=root, capture_output=True, text=True,
                              timeout=timeout, check=False)
        code, output = proc.returncode, proc.stdout + proc.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        code, output = 127 if isinstance(e, OSError) else 124, f"{type(e).__name__}: {e}\n"
    log.write_text(redact(output), encoding="utf-8")
    event = {"event": "run", "ts": kc.utc_now(), "criterion": cid, "kind": crit["kind"], "command": crit["command"],
             "exitCode": code, "logPath": str(log.relative_to(root)) if log.is_relative_to(root) else str(log),
             "logSha256": hashlib.sha256(log.read_bytes()).hexdigest(), "durationSec": round(time.monotonic() - start, 3),
             "run": n}
    append(root, goal, event)
    return 0, event


def evaluate(root: Path, goal: str) -> dict[str, Any]:
    """Status of every criterion from the ledger alone. A criterion passes when its latest run exited 0,
    the run's log still exists and its sha256 still matches what the ledger recorded."""
    data = load_goal(root, goal)
    events = read_ledger(root, goal)
    rows = []
    for c in data["criteria"]:
        runs = runs_for(events, c["id"])
        if not runs:
            rows.append({"criterion": c["id"], "kind": c["kind"], "status": "MISSING", "runs": 0})
            continue
        last = runs[-1]
        log = Path(last.get("logPath", ""))
        log = log if log.is_absolute() else root / log
        intact = log.is_file() and hashlib.sha256(log.read_bytes()).hexdigest() == last.get("logSha256")
        status = "PASS" if last.get("exitCode") == 0 and intact else ("TAMPERED" if not intact else "FAIL")
        rows.append({"criterion": c["id"], "kind": c["kind"], "status": status, "runs": len(runs),
                     "exitCode": last.get("exitCode"), "ts": last.get("ts"), "logPath": last.get("logPath")})
    passed = all(r["status"] == "PASS" for r in rows)
    done_recorded = any(e.get("event") == "done" for e in events)
    return {"goal": data["id"], "criteria": rows, "gate": "PASS" if passed else "REFUSED",
            "done": passed and done_recorded, "maxRuns": data.get("maxRuns")}


def cmd_gate(root: Path, goal: str) -> tuple[int, dict[str, Any]]:
    result = evaluate(root, goal)
    if result["gate"] != "PASS":
        return EXIT_REFUSED, result
    if not result["done"]:
        append(root, goal, {"event": "done", "ts": kc.utc_now(), "criteria": [r["criterion"] for r in result["criteria"]]})
        result["done"] = True
    return 0, result


def render(result: dict[str, Any]) -> str:
    lines = [f"goal {result['goal']}: gate {result['gate']}, done={'yes' if result['done'] else 'no'}"]
    for r in result["criteria"]:
        extra = f" exit={r.get('exitCode')} at {r.get('ts')} log {r.get('logPath')}" if r["runs"] else ""
        lines.append(f"  {r['criterion']} ({r['kind']}): {r['status']} after {r['runs']} run(s){extra}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="kilamu-evidence", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("init"); p.add_argument("goal"); p.add_argument("--goal", dest="text", required=True)
    p.add_argument("--criterion", action="append", default=[])
    p = sub.add_parser("run"); p.add_argument("goal"); p.add_argument("criterion"); p.add_argument("--timeout", type=float)
    p = sub.add_parser("checkpoint"); p.add_argument("goal"); p.add_argument("--note", required=True)
    for name in ("gate", "report"):
        p = sub.add_parser(name); p.add_argument("goal"); p.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    root = kc.project_root()
    if not kc.flag_enabled(FLAG, root):
        print(kc.disabled_message(FLAG), file=sys.stderr)
        return kc.EXIT_DISABLED
    try:
        if args.cmd == "init":
            print(json.dumps(cmd_init(root, args.goal, args.text, args.criterion), indent=2))
            return 0
        if args.cmd == "run":
            code, event = cmd_run(root, args.goal, args.criterion, args.timeout)
            print(json.dumps(event, indent=2))
            return code
        if args.cmd == "checkpoint":
            load_goal(root, args.goal)
            append(root, args.goal, {"event": "checkpoint", "ts": kc.utc_now(), "note": redact(args.note)[:2000]})
            return 0
        code, result = cmd_gate(root, args.goal) if args.cmd == "gate" else (0, evaluate(root, args.goal))
        print(json.dumps(result, indent=2) if args.json else render(result))
        return code
    except UsageError as e:
        print(f"kilamu-evidence: {e}", file=sys.stderr)
        return EXIT_USAGE


if __name__ == "__main__":
    sys.exit(main())
