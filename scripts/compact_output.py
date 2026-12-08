#!/usr/bin/env python3
"""Kilamu Code compact output: shrink noisy command output without losing errors (standard library only).

Library: ``compress(text)`` returns the compact text and its stats; ``redact(text)`` masks obvious secrets.
CLI:
  compact_output.py [--max-lines N] [--max-chars N] < output     compress stdin
  compact_output.py run [--timeout SEC] -- <command...>          run, save the full log, print compact output
``run`` exits with the command's exit code. One argument is run through ``sh -c``; several are exec'd as is.
Full logs go to ``.kilamu/state/logs/run-<id>.log`` (redacted, latest 50 kept). Switch:
``features.compact_output``; when false, ``run`` simply executes the command with untouched output.

Rules: strip ANSI codes, keep the last frame of carriage return progress lines, collapse identical
consecutive lines, drop dependency stack frames (site-packages, node_modules, node internals) but keep
project frames and the final exception line, keep error lines, test summaries and a few lines of context
around each error, then cap the result. Error lines are kept first; when the cap still forces omissions,
the output says how many error lines were dropped. Output that already fits passes through unchanged.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kilamu_common as kc  # noqa: E402

MAX_LINES = 80
MAX_CHARS = 6000
MAX_LINE_CHARS = 400
CONTEXT = 2
HEAD = 5
TAIL = 10
KEEP_LOGS = 50

# Priorities: lower is kept first.
P_ERROR, P_SUMMARY, P_FRAME, P_WARNING, P_CONTEXT, P_EDGE = range(6)

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")
ERROR_RE = re.compile(
    r"\b(?:error|errors|errored|fail|failed|failure|failures|failing|exception|traceback|panic|panicked|fatal"
    r"|assertionerror|segmentation fault|core dumped|abort(?:ed)?|undefined reference|cannot find|not found"
    r"|permission denied|syntaxerror|typeerror|referenceerror|valueerror|keyerror)\b"
    r"|^E\s{2,}|^FAILED\b|^ERROR\b|npm ERR!|^\s*[✗✕×✖]|error TS\d+|^\S+:\d+(?::\d+)?:\s*(?:error|fatal)"
    r"|^\S+:\d+:\d+: [A-Z]{1,3}\d{2,4}\b|^\s+\d+:\d+\s+error\b|^error(?:\[E\d+\])?:|^--- FAIL|^\s*at .*\bthrow\b",
    re.IGNORECASE,
)
SUMMARY_RE = re.compile(
    r"^=+ .*\b(?:passed|failed|error|errors|skipped|no tests ran)\b.* =+$|^\s*Tests?(?: Files)?\s*:?\s+\d+"
    r"|^\s*\d+ (?:passing|failing|pending|tests? (?:passed|failed))|^Ran \d+ tests?|^OK(?: \(|$)|^FAILED \("
    r"|^Found \d+ errors?|^(?:ok|FAIL)\s+\S+\s+[\d.]+s$|^test result:|^Summary|\b\d+ (?:passed|failed)\b",
    re.IGNORECASE,
)
WARNING_RE = re.compile(r"\bwarn(?:ing)?s?\b|^W\s{2,}", re.IGNORECASE)
PY_FRAME_RE = re.compile(r'^\s*File "([^"]+)", line \d+')
JS_FRAME_RE = re.compile(r"^\s+at (?:.*\()?((?:node:|file://)?[^()\s]+?)(?::\d+){1,2}\)?\s*$")
DEP_PATH_RE = re.compile(r"site-packages|dist-packages|node_modules|^node:|[\\/]lib[\\/]python\d|<frozen |internal[\\/]")

SECRET_PATTERNS: list[tuple[re.Pattern[str], int]] = [
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"), 0),
    (re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}"), 0),
    (re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}"), 0),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), 0),
    (re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b"), 0),
    (re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b"), 0),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"), 0),
    (re.compile(r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b"), 0),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"), 0),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"), 0),
    (re.compile(r"\bnpm_[A-Za-z0-9]{36}\b"), 0),
    (re.compile(r"\bhf_[A-Za-z0-9]{30,}\b"), 0),
    (re.compile(r"\b(?:Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{16,})"), 1),
    (re.compile(r"\b[a-z][a-z0-9+.-]*://[^\s:/@]+:([^\s@/]{3,})@", re.IGNORECASE), 1),
    (re.compile(
        r"\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key"
        r"|client[_-]?secret|credential)[A-Za-z0-9_.-]*)[\"']?\s*[:=]\s*[\"']?([^\s\"',;]{8,})", re.IGNORECASE), 2),
]
REDACTED = "[REDACTED]"


def redact(text: str) -> str:
    """Mask obvious secrets (same pattern set as src/core/redact.ts)."""
    for rx, group in SECRET_PATTERNS:
        if group == 0:
            text = rx.sub(REDACTED, text)
        else:
            text = rx.sub(lambda m, g=group: m.group(0)[: m.start(g) - m.start(0)] + REDACTED + m.group(0)[m.end(g) - m.start(0):], text)
    return text


def normalize(text: str) -> list[str]:
    """ANSI stripped lines, each carriage return progress line reduced to its last visible frame."""
    text = ANSI_RE.sub("", text).replace("\r\n", "\n")
    lines = []
    for line in text.split("\n"):
        if "\r" in line:
            frames = [f for f in line.split("\r") if f.strip()]
            line = frames[-1] if frames else ""
        lines.append(line)
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def is_error(line: str) -> bool:
    return bool(ERROR_RE.search(line))


@dataclass(frozen=True)
class CompactResult:
    text: str
    lines_in: int
    lines_out: int
    removed: int
    errors_total: int
    errors_omitted: int


def _drop_dependency_frames(lines: list[str]) -> list[str]:
    out: list[str] = []
    dropped = 0
    i = 0
    while i < len(lines):
        line = lines[i]
        py = PY_FRAME_RE.match(line)
        js = JS_FRAME_RE.match(line)
        path = py.group(1) if py else js.group(1) if js else None
        if path is not None and DEP_PATH_RE.search(path):
            dropped += 1
            i += 1
            if py and i < len(lines) and lines[i].startswith("    ") and not PY_FRAME_RE.match(lines[i]):
                i += 1  # the source line printed under a Python frame
            continue
        if dropped:
            out.append(f"    … {dropped} dependency frame{'s' if dropped > 1 else ''} omitted")
            dropped = 0
        out.append(line)
        i += 1
    if dropped:
        out.append(f"    … {dropped} dependency frame{'s' if dropped > 1 else ''} omitted")
    return out


def _collapse_repeats(lines: list[str]) -> list[str]:
    out: list[str] = []
    i = 0
    while i < len(lines):
        j = i
        while j + 1 < len(lines) and lines[j + 1] == lines[i]:
            j += 1
        n = j - i + 1
        out.append(lines[i] if n == 1 else f"{lines[i]} [×{n}]")
        i = j + 1
    return out


def _clip(line: str) -> str:
    return line if len(line) <= MAX_LINE_CHARS else line[: MAX_LINE_CHARS - 1] + "…"


def _render(lines: list[str], keep: set[int]) -> list[str]:
    out: list[str] = []
    gap = 0
    for i, line in enumerate(lines):
        if i in keep:
            if gap:
                out.append(f"… {gap} line{'s' if gap > 1 else ''} omitted …")
                gap = 0
            out.append(_clip(line))
        else:
            gap += 1
    if gap:
        out.append(f"… {gap} line{'s' if gap > 1 else ''} omitted …")
    return out


def _fits(rendered: list[str], max_lines: int, max_chars: int) -> bool:
    return len(rendered) <= max_lines and sum(len(x) + 1 for x in rendered) <= max_chars


def compress(text: str, max_lines: int = MAX_LINES, max_chars: int = MAX_CHARS) -> CompactResult:
    lines_in = normalize(text)
    n_in = len(lines_in)
    if _fits(lines_in, max_lines, max_chars) and all(len(x) <= MAX_LINE_CHARS for x in lines_in):
        out = "\n".join(lines_in)
        errors = sum(1 for x in lines_in if is_error(x))
        return CompactResult(out, n_in, n_in, 0, errors, 0)

    lines = _collapse_repeats(_drop_dependency_frames(lines_in))
    prio: dict[int, int] = {}

    def mark(i: int, p: int) -> None:
        if 0 <= i < len(lines) and p < prio.get(i, 99):
            prio[i] = p

    final_exc: set[int] = set()  # first unindented line after a Python traceback, e.g. "MyError: boom"
    tracing = False
    for i, line in enumerate(lines):
        if line.startswith("Traceback (most recent call last)"):
            tracing = True
        elif tracing and line and not line[0].isspace():
            final_exc.add(i)
            tracing = False
    error_idx = [i for i, x in enumerate(lines) if i in final_exc or is_error(x)]
    errors = set(error_idx)
    in_trace = False
    for i, line in enumerate(lines):
        if line.startswith("Traceback (most recent call last)"):
            in_trace = True
        if i in errors:
            mark(i, P_ERROR)
        elif SUMMARY_RE.search(line):
            mark(i, P_SUMMARY)
        elif in_trace and (PY_FRAME_RE.match(line) or line.startswith("    ")) or JS_FRAME_RE.match(line):
            mark(i, P_FRAME)
        elif WARNING_RE.search(line):
            mark(i, P_WARNING)
        if in_trace and line and not line[0].isspace() and not line.startswith("Traceback"):
            in_trace = False  # the final exception line closes the trace
    for i in error_idx:
        for d in range(1, CONTEXT + 1):
            mark(i - d, P_CONTEXT)
            mark(i + d, P_CONTEXT)
    for i in list(range(HEAD)) + list(range(len(lines) - TAIL, len(lines))):
        mark(i, P_EDGE)

    # Highest priority first; among error lines the last one (final exception or summary) leads.
    last_error = error_idx[-1] if error_idx else -1
    order = sorted(prio, key=lambda i: (prio[i], i != last_error, i))
    budget_lines = max_lines - 1  # room for the omitted errors note
    lo, hi = 0, len(order)
    while lo < hi:  # largest prefix of `order` whose rendering fits
        mid = (lo + hi + 1) // 2
        if _fits(_render(lines, set(order[:mid])), budget_lines, max_chars - 80):
            lo = mid
        else:
            hi = mid - 1
    keep = set(order[:lo])
    rendered = _render(lines, keep)
    omitted_errors = sum(1 for i in error_idx if i not in keep)
    if omitted_errors:
        rendered.append(f"… {omitted_errors} more error line{'s' if omitted_errors > 1 else ''} omitted (cap reached; see the full log)")
    return CompactResult("\n".join(rendered), n_in, len(rendered), max(0, n_in - len(rendered)), len(error_idx), omitted_errors)


# ---------------------------------------------------------------- runner

def _rotate(logs: Path) -> None:
    runs = sorted(logs.glob("run-*.log"), key=lambda p: (p.stat().st_mtime_ns, p.name))
    for old in runs[: max(0, len(runs) - KEEP_LOGS)]:
        try:
            old.unlink()
        except OSError:
            pass


def save_log(root: Path, command: str, output: str, exit_code: int, duration: float) -> Path:
    logs = kc.state_dir(root, "logs")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    digest = hashlib.sha256(f"{command}\0{time.time_ns()}\0{os.getpid()}".encode()).hexdigest()[:8]
    path = logs / f"run-{stamp}-{digest}.log"
    header = f"$ {redact(command)}\n# exit {exit_code}, {duration:.2f}s\n"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", errors="replace") as f:
        f.write(header + redact(output))
    _rotate(logs)
    return path


def footer(result: CompactResult, exit_code: int, duration: float, log: str) -> str:
    return (f"[kilamu-run] exit {exit_code} · {duration:.2f}s · {result.lines_in} lines → {result.lines_out}"
            f" ({result.removed} removed) · full log: {log}")


def run(argv: list[str], timeout: float | None = None, root: Path | None = None) -> int:
    root = root or kc.project_root()
    if not argv:
        print("usage: run_compact.sh <command...>", file=sys.stderr)
        return 2
    shell = len(argv) == 1
    command = argv[0] if shell else " ".join(argv)
    if not kc.flag_enabled("compact_output", root):
        return subprocess.call(["sh", "-c", argv[0]] if shell else argv)  # untouched output
    started = time.monotonic()
    try:
        proc = subprocess.run(["sh", "-c", argv[0]] if shell else argv, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, timeout=timeout, check=False)
        raw, code = proc.stdout, proc.returncode
    except subprocess.TimeoutExpired as e:
        raw, code = (e.stdout or b"") + f"\n[kilamu-run] timed out after {timeout}s\n".encode(), 124
    except OSError as e:
        raw, code = f"[kilamu-run] cannot run command: {e}\n".encode(), 127
    duration = time.monotonic() - started
    output = raw.decode("utf-8", errors="replace")
    try:
        log = save_log(root, command, output, code, duration)
        log_text = log.relative_to(root).as_posix() if log.is_relative_to(root) else str(log)
    except OSError as e:
        log_text = f"not saved ({e})"
    try:
        result = compress(redact(output))
        body = result.text
    except Exception as e:  # noqa: BLE001  (never hide output because compaction failed)
        kc.log_hook_error(root, "compact_output", e)
        body = redact(output)
        result = CompactResult(body, body.count("\n"), body.count("\n"), 0, 0, 0)
    if body:
        print(body)
    print(footer(result, code, duration, log_text))
    return code


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args and args[0] == "run":
        ap = argparse.ArgumentParser(prog="run_compact.sh")
        ap.add_argument("--timeout", type=float, default=None)
        ap.add_argument("command", nargs=argparse.REMAINDER)
        ns = ap.parse_args(args[1:])
        cmd = ns.command[1:] if ns.command[:1] == ["--"] else ns.command
        return run(cmd, ns.timeout)
    ap = argparse.ArgumentParser(description="Compress command output read from stdin.")
    ap.add_argument("--max-lines", type=int, default=MAX_LINES)
    ap.add_argument("--max-chars", type=int, default=MAX_CHARS)
    ns = ap.parse_args(args)
    result = compress(redact(sys.stdin.read()), ns.max_lines, ns.max_chars)
    print(result.text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
