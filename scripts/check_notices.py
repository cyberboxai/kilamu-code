#!/usr/bin/env python3
"""Notice audit for third-party code (ADOPTION.md row A5). Standard library only, no network.

Fails (exit 1) when:
  - a file listed in THIRD_PARTY_NOTICES.md is missing, or lacks its provenance header, source commit,
    copyright line or "MIT licence";
  - a file carries a provenance header but has no row in THIRD_PARTY_NOTICES.md;
  - a source repository named in the table has no licence section with the MIT text;
  - a file names a source project (OMC or ECC) without a provenance header or an explicit
    "no code was copied" statement.

Usage: python3 -I scripts/check_notices.py [--root DIR]
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

MARKER = 'Third-party provenance'
IDEA_ONLY = 'no code was copied'
SCAN_DIRS = ('src', 'hooks', 'scripts', 'agents', 'skills', 'bin')
SOURCE_NAMES = re.compile(r'oh-my-claudecode|yeachan-heo|affaan-m/ecc|Affaan Mustafa|Yeachan Heo')
ROW = re.compile(r'^\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*`([^`]+)`\s*\|\s*`([0-9a-f]{40})`\s*\|')
MIT_FIRST_LINE = 'Permission is hereby granted, free of charge, to any person obtaining a copy'


def audit(root: Path) -> list[str]:
    errors: list[str] = []
    notices_file = root / 'THIRD_PARTY_NOTICES.md'
    if not notices_file.is_file():
        return ['THIRD_PARTY_NOTICES.md is missing']
    notices = notices_file.read_text(encoding='utf-8')
    rows = [m.groups() for m in map(ROW.match, notices.splitlines()) if m]
    listed = {r[0] for r in rows}

    for dest, repo, src_path, sha in rows:
        f = root / dest
        if not f.is_file():
            errors.append(f'{dest}: listed in THIRD_PARTY_NOTICES.md but missing')
            continue
        head = f.read_text(encoding='utf-8', errors='replace')[:2000]
        for needle, what in ((MARKER, 'provenance header'), (sha, 'source commit'), (src_path, 'source path'),
                             ('Copyright (c)', 'copyright line'), ('MIT licence', 'licence name')):
            if needle not in head:
                errors.append(f'{dest}: header lacks the {what} ({needle})')
        section = re.search(rf'^## {re.escape(repo)}\s*$(.*?)(?=^## |\Z)', notices, re.M | re.S)
        if not section or 'MIT License' not in section.group(1) or MIT_FIRST_LINE not in section.group(1):
            errors.append(f'{dest}: no MIT licence section for repository "{repo}"')

    for d in SCAN_DIRS:
        base = root / d
        if not base.is_dir():
            continue
        for f in sorted(p for p in base.rglob('*') if p.is_file() and 'node_modules' not in p.parts and '__pycache__' not in p.parts):
            rel = f.relative_to(root).as_posix()
            if rel == 'scripts/check_notices.py':
                continue
            text = f.read_text(encoding='utf-8', errors='replace')
            if MARKER in text[:2000] and rel not in listed:
                errors.append(f'{rel}: has a provenance header but no row in THIRD_PARTY_NOTICES.md')
            elif SOURCE_NAMES.search(text) and rel not in listed and IDEA_ONLY not in text:
                errors.append(f'{rel}: names a source project without a provenance header or "{IDEA_ONLY}"')
    return errors


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--root', default=str(Path(__file__).resolve().parent.parent))
    errors = audit(Path(ap.parse_args().root))
    for e in errors:
        print(f'check_notices: {e}', file=sys.stderr)
    print(f'check_notices: {"FAIL" if errors else "OK"} ({len(errors)} problem(s))')
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
