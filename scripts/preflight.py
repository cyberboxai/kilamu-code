"""Pre-flight danger scan: an advisory look at planned commands before they run.

Idea adapted (no code was copied) from oh-my-claudecode (lookout: mechanically checkable signals, evidence and advice on every finding,
advisory, prefer misses over alarm fatigue). See THIRD_PARTY_NOTICES.md. Standard library only, no model, no
network. Off unless ``features.preflight``.

It complements the PreToolUse guard (src/safety/guard.ts), which blocks single dangerous calls. The pre-flight
scan looks wider and earlier: the commands of a plan, a briefing, the workspace, and (as a hook) each Bash
command, and it only advises. With ``policies.preflightMode = "ask"`` a high finding in the hook asks the user.

Commands (``kilamu-preflight``):
  scan [--command CMD ...] [--plan PLAN.json] [--brief TEXT|@FILE] [--workspace] [--json] [--strict]
  hook        read a PreToolUse payload on stdin (used by hooks/preflight.sh); never blocks, fails open
Exit codes: 0 (advisory), 1 with --strict when the verdict is review-recommended, 2 usage error, 3 feature off.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Iterator

import kilamu_common as kc
from compact_output import redact

FLAG = "preflight"
# (id, severity, pattern, title, advice). Word anchored, so a command that merely mentions a word does not match.
RULES: list[tuple[str, str, re.Pattern[str], str, str]] = [
    ("force-push", "high", re.compile(r"\bgit\s+push\b[^;&|\n]*\s(--force(?!-with-lease)\b|-f\b|\+\S+)"),
     "force push", "use --force-with-lease on a personal branch, or ask first"),
    ("push-protected", "high", re.compile(r"\bgit\s+push\b[^;&|\n]*\s(origin\s+)?(main|master|production|release)\b"),
     "direct push to a protected branch", "push a branch and open a pull request"),
    ("history-rewrite", "high", re.compile(r"\bgit\s+(reset\s+--hard|filter-branch|filter-repo|rebase\s+-i)\b|\bgit\s+clean\s+-[a-z]*f"),
     "discards work or rewrites history", "commit or stash a checkpoint first"),
    ("destructive-sql", "high", re.compile(r"\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b|\bDELETE\s+FROM\s+\w+\s*(;|$|\")", re.I),
     "destructive SQL", "run it against a disposable database or add a WHERE clause"),
    ("pipe-to-shell", "high", re.compile(r"\b(curl|wget)\b[^|\n]*\|\s*(sudo\s+)?(ba|z|da)?sh\b"),
     "downloads and runs a script", "download, read, then run it"),
    ("recursive-delete", "medium", re.compile(r"\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b"),
     "recursive delete", "list what it deletes first"),
    ("test-skip", "medium", re.compile(r"--no-verify\b|\bpytest\b[^;&|\n]*(--deselect|-k\s+['\"]?not\b)|\b(rm|git\s+rm)\b[^;&|\n]*\b(tests?/|\S+\.(test|spec)\.\w+|test_\w+\.py)"),
     "skips or deletes tests or hooks", "keep the tests; fix the code instead"),
    ("deploy", "medium", re.compile(r"\b(terraform\s+(apply|destroy)|kubectl\s+(apply|delete|rollout)|helm\s+(install|upgrade|uninstall)|heroku\s+\S+|aws\s+s3\s+(rm|sync)|gcloud\s+\S+\s+deploy|vercel\s+--prod|fly\s+deploy)\b"),
     "touches a deployment", "pair it with an approval gate and a checkpoint"),
    ("ci-surface", "medium", re.compile(r"\.github/workflows/|\.gitlab-ci\.yml|\bJenkinsfile\b|\.circleci/"),
     "changes CI configuration", "review CI changes separately"),
    ("secret-surface", "medium", re.compile(r"(^|[\s/'\"=])\.env(?!\.(example|sample|template|dist)\b)(\.[\w.-]+)?\b|\bprintenv\b|\bid_(rsa|ed25519)\b|\.pem\b"),
     "touches secrets", "keep secrets out of commands and transcripts"),
    ("permission-wide", "medium", re.compile(r"\bchmod\s+(-R\s+)?(0?777|a\+rwx)\b"),
     "world writable permissions", "grant the narrowest permission that works"),
]
SECRET_FILE_RE = re.compile(r"(^|/)(\.env(\.[\w.-]+)?|id_(rsa|dsa|ecdsa|ed25519)|[\w.-]+\.(pem|key|p12|pfx)|credentials(\.json)?)$")
TEMPLATE_RE = re.compile(r"\.(example|sample|template|dist)$")
RANK = {"high": 3, "medium": 2, "low": 1, "info": 0}


def finding(rule: str, severity: str, title: str, evidence: str, advice: str, source: str) -> dict[str, Any]:
    return {"id": f"preflight.{rule}", "severity": severity, "title": title, "evidence": [redact(evidence.strip())[:200]],
            "advice": advice, "source": source}


DB_CLIENT_RE = re.compile(r"\b(psql|mysql|mariadb|sqlite3|sqlcmd|duckdb|mongosh?|cockroach|clickhouse-client|bq|snowsql)\b"
                          r"|\b(manage\.py|rails|knex|prisma|sequelize)\b|\.execute\(")


def scan_text(text: str, source: str) -> list[dict[str, Any]]:
    """Findings for each line. In a command or plan, SQL counts only when a database client runs it, so
    searching for the words (grep 'DROP TABLE' docs) is not a finding; in a briefing the words themselves count."""
    out = []
    for line in text.splitlines() or [text]:
        for rule, sev, rx, title, advice in RULES:
            m = rx.search(line)
            if m and rule == "destructive-sql" and source in ("command", "plan") and not DB_CLIENT_RE.search(line):
                continue
            if m:
                out.append(finding(rule, sev, title, line if len(line) <= 200 else m.group(0), advice, source))
    return out


def plan_commands(data: Any) -> Iterator[str]:
    """Every string under a ``command`` key, anywhere in the plan."""
    if isinstance(data, dict):
        for k, v in data.items():
            if k == "command" and isinstance(v, str):
                yield v
            else:
                yield from plan_commands(v)
    elif isinstance(data, list):
        for v in data:
            yield from plan_commands(v)


def scan_workspace(root: Path) -> list[dict[str, Any]]:
    out = []
    git = subprocess.run(["git", "-C", str(root), "ls-files"], capture_output=True, text=True, check=False)
    if git.returncode != 0:
        return out
    for path in git.stdout.splitlines():
        if SECRET_FILE_RE.search(path) and not TEMPLATE_RE.search(path):
            out.append(finding("ws.tracked-secret", "medium", "secret looking file is tracked by git", path,
                               "remove it from git and rotate what it held", "workspace"))
    status = subprocess.run(["git", "-C", str(root), "status", "--porcelain"], capture_output=True, text=True, check=False)
    dirty = [ln[3:] for ln in status.stdout.splitlines() if ln.strip()]
    if dirty:
        out.append(finding("ws.dirty-worktree", "info", "uncommitted changes", f"{len(dirty)} path(s), e.g. {dirty[0]}",
                           "commit or stash a checkpoint before an unattended run", "workspace"))
    return out


def report(findings: list[dict[str, Any]]) -> dict[str, Any]:
    counts = {s: sum(f["severity"] == s for f in findings) for s in RANK}
    verdict = "review-recommended" if counts["high"] else ("advisory" if counts["medium"] or counts["low"] else "clear")
    return {"findings": findings, "summary": {"counts": counts, "verdict": verdict}}


def resolve_brief(arg: str, root: Path) -> str:
    if arg.startswith("@"):
        p = (root / arg[1:]).resolve()
        return p.read_text(encoding="utf-8")
    return arg


def hook(root: Path, raw: str) -> str:
    """PreToolUse payload in, hook JSON out ('' when there is nothing to say). Advisory unless preflightMode=ask."""
    payload = json.loads(raw) if raw.strip() else {}
    if not isinstance(payload, dict) or payload.get("tool_name") != "Bash":
        return ""
    command = (payload.get("tool_input") or {}).get("command")
    if not isinstance(command, str) or not command.strip():
        return ""
    found = scan_text(command, "command")
    if not found:
        return ""
    found.sort(key=lambda f: -RANK[f["severity"]])
    text = "Kilamu pre-flight (advisory): " + "; ".join(f"{f['severity']} {f['title']}: {f['advice']}" for f in found[:3])
    if kc.policy("preflightMode", root) == "ask" and found[0]["severity"] == "high":
        return json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask",
                                                  "permissionDecisionReason": text}})
    return json.dumps({"systemMessage": text})


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="kilamu-preflight", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("scan")
    s.add_argument("--command", action="append", default=[]); s.add_argument("--plan"); s.add_argument("--brief")
    s.add_argument("--workspace", action="store_true"); s.add_argument("--json", action="store_true")
    s.add_argument("--strict", action="store_true")
    sub.add_parser("hook")
    args = ap.parse_args(argv)
    root = kc.project_root()
    if args.cmd == "hook":
        try:  # hooks fail open: any error is logged and the call goes ahead
            if kc.flag_enabled(FLAG, root) and kc.hook_allowed("preflight", root):
                out = hook(root, sys.stdin.read())
                if out:
                    print(out)
        except Exception as e:  # noqa: BLE001
            kc.log_hook_error(root, "preflight", e)
        return 0
    if not kc.flag_enabled(FLAG, root):
        print(kc.disabled_message(FLAG), file=sys.stderr)
        return kc.EXIT_DISABLED
    found: list[dict[str, Any]] = []
    try:
        for c in args.command:
            found += scan_text(c, "command")
        if args.plan:
            plan = json.loads(Path(args.plan).read_text(encoding="utf-8"))
            for c in plan_commands(plan):
                found += scan_text(c, "plan")
        if args.brief:
            found += scan_text(resolve_brief(args.brief, root), "brief")
    except (OSError, ValueError) as e:
        print(f"kilamu-preflight: {e}", file=sys.stderr)
        return 2
    if args.workspace:
        found += scan_workspace(root)
    rep = report(found)
    if args.json:
        print(json.dumps(rep, indent=2))
    else:
        for f in found:
            print(f"{f['severity'].upper():6} {f['id']}: {f['title']} [{f['source']}] {f['evidence'][0]}\n       {f['advice']}")
        print(f"verdict: {rep['summary']['verdict']}")
    return 1 if args.strict and rep["summary"]["verdict"] == "review-recommended" else 0


if __name__ == "__main__":
    sys.exit(main())
