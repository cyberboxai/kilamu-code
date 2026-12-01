#!/usr/bin/env python3
"""Small answers from the Kilamu repo map (regenerated first when the repo changed).

  who-imports <file>   files that import <file>
  tests-for <file>     tests mapped to <file> (by imports and naming convention)
  symbols <file>       top level symbols of <file> with one line signatures
  find <symbol>        where a symbol is defined (exact name, else case insensitive substring)
  commands             detected build, lint, test and type check commands
  build                regenerate the map and print where it is
Output is capped at 40 lines. Exit 1 when the file is not in the map, 2 on usage errors.
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kilamu_common as kc  # noqa: E402
import repomap  # noqa: E402

MAX_LINES = 40
USAGE = "usage: kilamu-map [--root DIR] who-imports|tests-for|symbols <file> | find <symbol> | commands | build"


def _cap(lines: list[str]) -> list[str]:
    if len(lines) <= MAX_LINES:
        return lines
    return lines[: MAX_LINES - 1] + [f"… {len(lines) - MAX_LINES + 1} more"]


def _rel(root: Path, arg: str) -> str:
    p = Path(arg)
    if not p.is_absolute():
        p = Path.cwd() / p
    try:
        return p.resolve().relative_to(root).as_posix()
    except ValueError:
        return arg.replace("\\", "/").lstrip("./")


def query(root: Path, cmd: str, arg: str | None) -> tuple[int, list[str]]:
    """(exit code, output lines) for one query against a fresh map. Pure apart from the map rebuild."""
    full = repomap.ensure(root)
    if full is None:
        return 0, ["repo map disabled (features.repomap is false)"]
    if cmd == "build":
        return 0, [f"repo map: {len(full['files'])} files -> .kilamu/state/repomap.md and repomap.json"]
    if cmd == "commands":
        lines = [f"{cat}: {c['command']} ({c['source']})" for cat in ("build", "lint", "test", "typecheck") for c in full["commands"][cat]]
        return 0, _cap(lines or ["no commands detected"])
    if arg is None:
        return 2, [USAGE]
    if cmd == "find":
        defs = [(r, s) for r, e in full["files"].items() for s in e["symbols"]]
        exact = [(r, s) for r, s in defs if s["name"] == arg]
        hits = exact or [(r, s) for r, s in defs if arg.lower() in s["name"].lower()]
        lines = [f"{r}:{s['line']}: {s['sig']}" for r, s in sorted(hits, key=lambda x: (x[0], x[1]["line"]))]
        return (0, _cap(lines)) if lines else (1, [f"no symbol matching {arg!r}"])
    rel = _rel(root, arg)
    if rel not in full["files"]:
        return 1, [f"not in repo map: {rel}"]
    if cmd == "who-imports":
        lines = full["imported_by"].get(rel, [])
        return 0, _cap(lines or [f"no internal file imports {rel}"])
    if cmd == "tests-for":
        lines = [rel] if rel in full["test_files"] else full["tests_for"].get(rel, [])
        return 0, _cap(lines or [f"no tests mapped to {rel}"])
    if cmd == "symbols":
        e = full["files"][rel]
        if e.get("unparsed"):
            return 0, [f"{rel}: unparsed ({e.get('error', '')})"]
        lines = [f"{s['line']}: {s['sig']}" for s in e["symbols"]]
        return 0, _cap(lines or [f"no top level symbols in {rel} ({e['lang']})"])
    return 2, [USAGE]


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    root_arg = None
    if len(args) >= 2 and args[0] == "--root":
        root_arg, args = args[1], args[2:]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__ if args else USAGE)
        return 0 if args else 2
    root = kc.project_root(root_arg)
    code, lines = query(root, args[0], args[1] if len(args) > 1 else None)
    print("\n".join(lines), file=sys.stdout if code == 0 else sys.stderr)
    return code


if __name__ == "__main__":
    sys.exit(main())
