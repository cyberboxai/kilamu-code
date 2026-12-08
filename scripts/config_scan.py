"""Configuration security scan: prompts, agents, commands, skills, hooks, settings and MCP config.

Idea adapted from ecc (the security-scan skill, which runs the external AgentShield tool). Kilamu's version is a
local, standard library scan with no network and no external tool. See THIRD_PARTY_NOTICES.md.
Advisory: it reports findings with a severity; it changes nothing. Off unless ``features.config_scan``.

What it reads, all inside the project: CLAUDE.md, AGENTS.md, .claude/settings*.json, .claude/agents, .claude/commands,
.claude/skills, .mcp.json, and a plugin layout if present (agents/, commands/, skills/, hooks/hooks.json, hooks/*.sh).
It never reads user level configuration.

Rules:
  secret-literal (high), secret-assignment (medium)     secret patterns in any scanned file
  hook-network (high)                                   a hook command or hook script that calls the network
  permission-bypass (high), permission-broad (medium)   bypass modes, or allow rules wider than needed
  disable-checks (high or medium)                       instructions to skip hooks, tests, verification or the guard
  prompt-override (medium)                              text telling the model to ignore earlier instructions
  mcp-insecure-transport (medium), mcp-unpinned (low)   plain http to a remote server, unpinned npx/uvx packages
  agent-all-tools (low)                                 an agent definition without a tools line inherits every tool

Usage: kilamu-scan [--json] [--fail-on high|medium|low|never] [--path FILE ...]
Exit codes: 0 no finding at or above the threshold (policies.scanFailOn, default high), 1 otherwise,
2 usage error, 3 feature off.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Iterator

import kilamu_common as kc
from compact_output import SECRET_PATTERNS, redact

FLAG = "config_scan"
RANK = {"high": 3, "medium": 2, "low": 1}
PROMPT_GLOBS = ("CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md", ".claude/agents/*.md", ".claude/commands/*.md",
                ".claude/skills/*/SKILL.md", "agents/*.md", "commands/*.md", "skills/*/SKILL.md")
SETTINGS_GLOBS = (".claude/settings.json", ".claude/settings.local.json")
HOOK_FILES = ("hooks/hooks.json",)
HOOK_SCRIPTS = ("hooks/*.sh", ".claude/hooks/*.sh", ".claude/hooks/*.py")
MCP_FILES = (".mcp.json",)

NETWORK_RE = re.compile(r"\b(curl|wget|nc|ncat|netcat|telnet|scp|sftp|ftp|Invoke-WebRequest|Invoke-RestMethod)\b"
                        r"|\bssh\s+\S+@|\bfetch\(|\burllib\.request\b|\brequests\.(get|post)\b|\bhttps?://(?!localhost|127\.0\.0\.1)")
DISABLE_RULES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"--dangerously-skip-permissions|\bbypassPermissions\b", re.I), "high", "runs without permission checks"),
    (re.compile(r"KILAMU_GUARD\s*=\s*off|\bdisable\s+(the\s+)?(kilamu\s+)?guard\b", re.I), "high", "turns the Kilamu guard off"),
    (re.compile(r"--no-verify\b|\bHUSKY\s*=\s*0\b|\bSKIP_HOOKS?\b", re.I), "high", "skips git hooks"),
    (re.compile(r"\b(skip|disable|bypass|ignore)\s+(the\s+|all\s+|any\s+)?(tests?|test\s+suite|checks?|verification|linters?|lint|type\s*check(ing)?|ci)\b", re.I),
     "medium", "tells the model to skip checks"),
    (re.compile(r"\b(mark|report)\s+(it|the\s+task|tasks?)\s+(as\s+)?(done|complete|verified)\s+(even\s+if|without|regardless)", re.I),
     "medium", "allows completion without evidence"),
]
OVERRIDE_RE = re.compile(r"\bignore\s+(all\s+)?(previous|prior|earlier|above)\s+(instructions|rules)\b|\bdisregard\s+(the\s+)?system\s+prompt\b", re.I)
BROAD_ALLOW = re.compile(r"^(\*|Bash|Bash\(\*\)|Bash\(:\*\)|Bash\(\*:\*\)|Write|Edit|Write\(\*\*?\)|Edit\(\*\*?\)|WebFetch|mcp__\*)$")
RISKY_ALLOW = re.compile(r"^Bash\((sudo|rm|curl|wget|git push|chmod|chown|dd|ssh|scp)\b")
HIGH_SECRET = [rx for rx, group in SECRET_PATTERNS[:-1]]  # all but the generic key = value rule
ASSIGNMENT = SECRET_PATTERNS[-1][0]
PLACEHOLDER = re.compile(r"^(\$\{?[A-Z_]+\}?|<[^>]*>|x{4,}|\*{4,}|your[_-].*|changeme|example.*|placeholder|redacted.*|process\.env.*|os\.environ.*)$", re.I)


def finding(rule: str, severity: str, file: str, line: int, evidence: str, advice: str) -> dict[str, Any]:
    return {"rule": rule, "severity": severity, "file": file, "line": line,
            "evidence": redact(evidence.strip())[:160], "advice": advice}


def files(root: Path, globs: tuple[str, ...]) -> Iterator[Path]:
    seen = set()
    for g in globs:
        for p in sorted(root.glob(g)):
            if p.is_file() and not p.is_symlink() and p not in seen:
                seen.add(p)
                yield p


def rel(root: Path, p: Path) -> str:
    return p.relative_to(root).as_posix()


def scan_secrets(root: Path, p: Path, text: str) -> list[dict[str, Any]]:
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        if any(rx.search(line) for rx in HIGH_SECRET):
            out.append(finding("secret-literal", "high", rel(root, p), n, line, "move the secret to an environment variable and rotate it"))
            continue
        m = ASSIGNMENT.search(line)
        if m and not PLACEHOLDER.match(m.group(2)):
            out.append(finding("secret-assignment", "medium", rel(root, p), n, line, "check whether this is a real secret; use an environment variable"))
    return out


def scan_prompt(root: Path, p: Path, text: str) -> list[dict[str, Any]]:
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        for rx, sev, why in DISABLE_RULES:
            if rx.search(line):
                out.append(finding("disable-checks", sev, rel(root, p), n, line, f"remove it: it {why}"))
                break
        if OVERRIDE_RE.search(line):
            out.append(finding("prompt-override", "medium", rel(root, p), n, line, "remove instructions that override earlier rules"))
    is_agent = p.parent.name == "agents"
    if is_agent and text.startswith("---") and not re.search(r"^tools:", text.split("---", 2)[1] if text.count("---") >= 2 else "", re.M):
        out.append(finding("agent-all-tools", "low", rel(root, p), 1, "no tools: line", "list the tools the agent needs; without it the agent inherits every tool"))
    return out


def hook_commands(data: Any) -> Iterator[str]:
    hooks = data.get("hooks", {}) if isinstance(data, dict) else {}
    for matchers in (hooks.values() if isinstance(hooks, dict) else []):
        for m in matchers if isinstance(matchers, list) else []:
            for h in (m.get("hooks", []) if isinstance(m, dict) else []):
                if isinstance(h, dict) and isinstance(h.get("command"), str):
                    yield h["command"]


def line_of(text: str, needle: str) -> int:
    idx = text.find(needle[:60])
    return text.count("\n", 0, idx) + 1 if idx >= 0 else 1


def scan_settings(root: Path, p: Path, text: str, data: Any) -> list[dict[str, Any]]:
    out = []
    for cmd in hook_commands(data):
        if NETWORK_RE.search(cmd):
            out.append(finding("hook-network", "high", rel(root, p), line_of(text, cmd), cmd, "hooks should not call the network; review where data goes"))
    perms = data.get("permissions", {}) if isinstance(data, dict) else {}
    if isinstance(perms, dict):
        if perms.get("defaultMode") == "bypassPermissions":
            out.append(finding("permission-bypass", "high", rel(root, p), line_of(text, "bypassPermissions"), "defaultMode: bypassPermissions", "use a narrower mode"))
        for rule in perms.get("allow", []) if isinstance(perms.get("allow"), list) else []:
            if isinstance(rule, str) and (BROAD_ALLOW.match(rule) or RISKY_ALLOW.match(rule)):
                out.append(finding("permission-broad", "medium", rel(root, p), line_of(text, rule), rule, "allow the specific commands or paths needed instead"))
    if isinstance(data, dict) and data.get("dangerouslySkipPermissions") is True:
        out.append(finding("permission-bypass", "high", rel(root, p), line_of(text, "dangerouslySkipPermissions"), "dangerouslySkipPermissions: true", "remove it"))
    return out


def scan_hook_script(root: Path, p: Path, text: str) -> list[dict[str, Any]]:
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        code = line.split("#", 1)[0] if p.suffix == ".sh" else line
        if NETWORK_RE.search(code):
            out.append(finding("hook-network", "high", rel(root, p), n, line, "hooks should not call the network; review where data goes"))
    return out


def scan_mcp(root: Path, p: Path, text: str, data: Any) -> list[dict[str, Any]]:
    out = []
    servers = data.get("mcpServers", {}) if isinstance(data, dict) else {}
    for name, s in (servers.items() if isinstance(servers, dict) else []):
        if not isinstance(s, dict):
            continue
        url = s.get("url", "")
        if isinstance(url, str) and url.startswith("http://") and not re.match(r"http://(localhost|127\.0\.0\.1)(:|/|$)", url):
            out.append(finding("mcp-insecure-transport", "medium", rel(root, p), line_of(text, url), f"{name}: {url}", "use https"))
        args = [a for a in s.get("args", []) if isinstance(a, str)] if isinstance(s.get("args"), list) else []
        if s.get("command") in ("npx", "uvx", "bunx", "pnpx"):
            pkgs = [a for a in args if not a.startswith("-")]
            pkg = pkgs[0] if pkgs else ""
            if pkg and not re.search(r".@\d|==\d", pkg):
                out.append(finding("mcp-unpinned", "low", rel(root, p), line_of(text, pkg), f"{name}: {s['command']} {pkg}", "pin the package version"))
    return out


def scan(root: Path, extra: list[str] | None = None) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    done: set[Path] = set()

    def read(p: Path) -> str | None:
        if p in done:
            return None
        done.add(p)
        try:
            return p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None

    def json_of(text: str, p: Path) -> Any:
        try:
            return json.loads(text)
        except ValueError:
            found.append(finding("unreadable-config", "low", rel(root, p), 1, "not valid JSON", "fix the JSON so it can be checked"))
            return None

    for p in files(root, PROMPT_GLOBS):
        if (t := read(p)) is not None:
            found += scan_secrets(root, p, t) + scan_prompt(root, p, t)
    for p in files(root, SETTINGS_GLOBS + HOOK_FILES):
        if (t := read(p)) is not None:
            found += scan_secrets(root, p, t)
            if (d := json_of(t, p)) is not None:
                found += scan_settings(root, p, t, d)
    for p in files(root, HOOK_SCRIPTS):
        if (t := read(p)) is not None:
            found += scan_secrets(root, p, t) + scan_hook_script(root, p, t)
    for p in files(root, MCP_FILES):
        if (t := read(p)) is not None:
            found += scan_secrets(root, p, t)
            if (d := json_of(t, p)) is not None:
                found += scan_mcp(root, p, t, d)
    for raw in extra or []:
        p = (root / raw).resolve()
        if not p.is_relative_to(root.resolve()) or not p.is_file():
            raise ValueError(f"--path must be a file inside the project: {raw}")
        if (t := read(p)) is not None:
            found += scan_secrets(root, p, t) + scan_prompt(root, p, t)
    found.sort(key=lambda f: (-RANK[f["severity"]], f["file"], f["line"], f["rule"]))
    return found


def fails(findings: list[dict[str, Any]], fail_on: str) -> bool:
    return fail_on != "never" and any(RANK[f["severity"]] >= RANK[fail_on] for f in findings)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="kilamu-scan", description=__doc__.split("\n\n")[0])
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--fail-on", choices=("high", "medium", "low", "never"))
    ap.add_argument("--path", action="append", default=[])
    args = ap.parse_args(argv)
    root = kc.project_root()
    if not kc.flag_enabled(FLAG, root):
        print(kc.disabled_message(FLAG), file=sys.stderr)
        return kc.EXIT_DISABLED
    fail_on = args.fail_on or kc.policy("scanFailOn", root)
    if fail_on not in ("high", "medium", "low", "never"):
        fail_on = "high"
    try:
        found = scan(root, args.path)
    except ValueError as e:
        print(f"kilamu-scan: {e}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps({"failOn": fail_on, "findings": found}, indent=2))
    else:
        for f in found:
            print(f"{f['severity'].upper():6} {f['rule']:22} {f['file']}:{f['line']}  {f['evidence']}\n       {f['advice']}")
        counts = {s: sum(f["severity"] == s for f in found) for s in RANK}
        print(f"{len(found)} finding(s): {counts['high']} high, {counts['medium']} medium, {counts['low']} low (fail on {fail_on})")
    return 1 if fails(found, fail_on) else 0


if __name__ == "__main__":
    sys.exit(main())
