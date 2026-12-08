"""Install ownership: a manifest of the files Kilamu wrote, so doctor and uninstall touch only those files.

Idea adapted from ecc (install-state with one record per written file, doctor for drift and missing files,
uninstall of managed files only, duplicate install detection). See THIRD_PARTY_NOTICES.md.
Standard library only, no model, no network. Off unless ``features.install_manifest``.

The manifest is ``<data dir>/install-manifest.json``. Only files inside the project are accepted; an entry
that points outside it (for example after a hand edit) is refused, never deleted.

Commands (``kilamu-own``):
  record PATH... [--kind KIND]   record files Kilamu wrote, with their sha256
  record-init                    record the files `kilamu init` writes (config, data dir .gitignore, trust token)
  forget PATH...                 drop entries without touching the files
  doctor [--json]                report drifted and missing files, and duplicate Kilamu hooks, skills or agents
  uninstall [--dry-run] [--force]
                                 delete unchanged manifest files; a file whose hash changed is kept unless --force
Exit codes: 0 ok, 1 doctor found problems or uninstall kept files, 2 usage error, 3 feature off.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

import kilamu_common as kc

FLAG = "install_manifest"
SCHEMA = "kilamu.install.v1"
INIT_FILES = ("config.json", ".gitignore", ".trust-token")
# Commands that identify a Kilamu hook, whichever copy of the plugin registered it.
KILAMU_HOOK_RE = re.compile(r"(?:^|[/\"'\s])(?:hooks/(guard|post-tool-use|track-read|telemetry|preflight)\.sh|bin/kilamu\"?\s+hook\s+([a-z-]+))")


class UsageError(Exception):
    pass


def manifest_path(root: Path) -> Path:
    return kc.data_dir(root) / "install-manifest.json"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def rel_inside(root: Path, path: str | Path) -> str | None:
    """Project relative POSIX path, or None when the path leaves the project (after resolving symlinks)."""
    p = Path(path)
    p = p if p.is_absolute() else root / p
    try:
        rel = p.resolve().relative_to(root.resolve())
    except ValueError:
        return None
    return rel.as_posix() if rel.parts else None


def load(root: Path) -> dict[str, Any]:
    try:
        data = json.loads(manifest_path(root).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"schema": SCHEMA, "entries": []}
    except ValueError as e:
        raise UsageError(f"manifest is not valid JSON: {e}") from e
    if not isinstance(data, dict) or data.get("schema") != SCHEMA or not isinstance(data.get("entries"), list):
        raise UsageError(f"manifest schema must be {SCHEMA}")
    return data


def save(root: Path, data: dict[str, Any]) -> None:
    d = kc.data_dir(root)
    if d.is_symlink():
        raise UsageError("refusing a symlinked data dir")
    d.mkdir(parents=True, exist_ok=True)
    data["entries"].sort(key=lambda e: e["path"])
    kc.write_json_atomic(manifest_path(root), data)


def record(root: Path, paths: list[str], kind: str = "file") -> list[dict[str, Any]]:
    data = load(root)
    by_path = {e["path"]: e for e in data["entries"] if isinstance(e, dict) and "path" in e}
    added = []
    for raw in paths:
        rel = rel_inside(root, raw)
        if rel is None:
            raise UsageError(f"refusing a path outside the project: {raw}")
        full = root / rel
        if full.is_symlink() or not full.is_file():
            raise UsageError(f"not a regular file: {raw}")
        entry = {"path": rel, "sha256": sha256(full), "kind": kind, "recordedAt": kc.utc_now()}
        by_path[rel] = entry
        added.append(entry)
    data["entries"] = list(by_path.values())
    save(root, data)
    return added


def record_init(root: Path) -> list[dict[str, Any]]:
    d = kc.data_dir(root)
    files = [str(d / f) for f in INIT_FILES if (d / f).is_file() and not (d / f).is_symlink()]
    if not files:
        raise UsageError("no files from `kilamu init` found; run kilamu init first")
    return record(root, files, kind="init")


def forget(root: Path, paths: list[str]) -> int:
    data = load(root)
    drop = {rel_inside(root, p) or p for p in paths}
    before = len(data["entries"])
    data["entries"] = [e for e in data["entries"] if e.get("path") not in drop]
    save(root, data)
    return before - len(data["entries"])


def inspect(root: Path) -> list[dict[str, Any]]:
    out = []
    for e in load(root)["entries"]:
        path = e.get("path") if isinstance(e, dict) else None
        # rel_inside resolves symlinks: a path that is (or passes through) a symlink no longer equals itself
        # and is refused, so uninstall never follows a link to delete its target.
        rel = rel_inside(root, path) if isinstance(path, str) else None
        if rel is None or rel != path:
            out.append({"path": str(path), "status": "refused", "detail": "outside the project or behind a symlink"})
            continue
        full = root / rel
        if not full.is_file():
            out.append({"path": rel, "status": "missing"})
        elif sha256(full) != e.get("sha256"):
            out.append({"path": rel, "status": "drifted", "detail": "content changed since it was recorded"})
        else:
            out.append({"path": rel, "status": "ok"})
    return out


def plugin_root() -> Path:
    env = os.environ.get("CLAUDE_PLUGIN_ROOT")
    return Path(env).resolve() if env else Path(__file__).resolve().parents[1]


def _frontmatter_name(text: str) -> str | None:
    m = re.search(r"^name:\s*([A-Za-z0-9_.-]+)\s*$", text[:2000], re.MULTILINE)
    return m.group(1) if m else None


def duplicates(root: Path, plugin: Path | None = None) -> list[dict[str, str]]:
    """Kilamu hooks, skills or agents installed a second time in the project's .claude directory."""
    plugin = plugin or plugin_root()
    found: list[dict[str, str]] = []
    seen: dict[str, str] = {}
    claude = root / ".claude"
    for name in ("settings.json", "settings.local.json"):
        f = claude / name
        try:
            hooks = json.loads(f.read_text(encoding="utf-8")).get("hooks", {})
        except (OSError, ValueError, AttributeError):
            continue
        for event, matchers in (hooks.items() if isinstance(hooks, dict) else []):
            for m in matchers if isinstance(matchers, list) else []:
                for h in (m.get("hooks", []) if isinstance(m, dict) else []):
                    cmd = h.get("command", "") if isinstance(h, dict) else ""
                    hit = KILAMU_HOOK_RE.search(cmd)
                    if not hit:
                        continue
                    hook = hit.group(1) or hit.group(2)
                    key = f"{event}:{hook}"
                    where = f".claude/{name}"
                    found.append({"kind": "hook", "name": key, "where": where,
                                  "detail": "the Kilamu plugin already registers this hook" if key not in seen
                                  else f"also registered in {seen[key]}"})
                    seen.setdefault(key, where)
    ours_skills = {p.parent.name for p in (plugin / "skills").glob("*/SKILL.md")}
    for p in sorted((claude / "skills").glob("*/SKILL.md")):
        name = _frontmatter_name(p.read_text(encoding="utf-8", errors="replace")) or p.parent.name
        if name in ours_skills or p.parent.name in ours_skills:
            found.append({"kind": "skill", "name": name, "where": p.relative_to(root).as_posix(),
                          "detail": "same name as a Kilamu skill"})
    ours_agents = {p.stem for p in (plugin / "agents").glob("*.md")}
    for p in sorted((claude / "agents").glob("*.md")):
        name = _frontmatter_name(p.read_text(encoding="utf-8", errors="replace")) or p.stem
        if name in ours_agents:
            found.append({"kind": "agent", "name": name, "where": p.relative_to(root).as_posix(),
                          "detail": "same name as a Kilamu agent"})
    return found


def doctor(root: Path) -> dict[str, Any]:
    files = inspect(root)
    dups = duplicates(root)
    problems = [f for f in files if f["status"] != "ok"]
    return {"files": files, "duplicates": dups, "healthy": not problems and not dups}


def uninstall(root: Path, dry_run: bool = False, force: bool = False) -> dict[str, list[str]]:
    data = load(root)
    result: dict[str, list[str]] = {"removed": [], "kept": [], "refused": [], "missing": []}
    remaining = []
    for item, entry in zip(inspect(root), data["entries"]):
        status, rel = item["status"], item["path"]
        if status == "refused":
            result["refused"].append(rel)
            remaining.append(entry)
        elif status == "missing":
            result["missing"].append(rel)
        elif status == "drifted" and not force:
            result["kept"].append(rel)
            remaining.append(entry)
        else:
            if not dry_run:
                (root / rel).unlink()
            result["removed"].append(rel)
    if not dry_run:
        data["entries"] = remaining
        if remaining:
            save(root, data)
        else:
            manifest_path(root).unlink(missing_ok=True)
    return result


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="kilamu-own", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("record"); p.add_argument("paths", nargs="+"); p.add_argument("--kind", default="file")
    sub.add_parser("record-init")
    p = sub.add_parser("forget"); p.add_argument("paths", nargs="+")
    p = sub.add_parser("doctor"); p.add_argument("--json", action="store_true")
    p = sub.add_parser("uninstall"); p.add_argument("--dry-run", action="store_true"); p.add_argument("--force", action="store_true")
    args = ap.parse_args(argv)
    root = kc.project_root()
    if not kc.flag_enabled(FLAG, root):
        print(kc.disabled_message(FLAG), file=sys.stderr)
        return kc.EXIT_DISABLED
    try:
        if args.cmd in ("record", "record-init"):
            added = record(root, args.paths, args.kind) if args.cmd == "record" else record_init(root)
            print("\n".join(f"recorded {e['path']} {e['sha256'][:12]}" for e in added))
            return 0
        if args.cmd == "forget":
            print(f"forgot {forget(root, args.paths)} entr(ies)")
            return 0
        if args.cmd == "doctor":
            rep = doctor(root)
            if args.json:
                print(json.dumps(rep, indent=2))
            else:
                for f in rep["files"]:
                    print(f"{f['status']:8} {f['path']}" + (f"  ({f['detail']})" if f.get("detail") else ""))
                for d in rep["duplicates"]:
                    print(f"duplicate {d['kind']} {d['name']} in {d['where']}: {d['detail']}")
                print("healthy" if rep["healthy"] else "problems found")
            return 0 if rep["healthy"] else 1
        res = uninstall(root, args.dry_run, args.force)
        verb = "would remove" if args.dry_run else "removed"
        for k, label in (("removed", verb), ("kept", "kept (changed since install; --force to remove)"),
                         ("refused", "refused (outside the project)"), ("missing", "already gone")):
            for path in res[k]:
                print(f"{label}: {path}")
        return 1 if res["kept"] or res["refused"] else 0
    except UsageError as e:
        print(f"kilamu-own: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
