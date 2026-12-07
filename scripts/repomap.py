#!/usr/bin/env python3
"""Kilamu Code repo map: a compact, deterministic map of a repository (standard library only).

Writes ``<data dir>/state/repomap.json`` (full) and ``<data dir>/state/repomap.md`` (compact,
capped at ``--max-tokens`` estimated as characters / 4). Same repo state gives byte identical
files. Parsing is incremental: a file is reparsed only when its size or mtime changed and its
content hash differs. A file that fails to parse is recorded as unparsed, never fatal.

Extraction: Python through ``ast``; TypeScript and JavaScript through conservative regexes;
other languages are listed without symbols. Switch: ``features.repomap`` in .kilamu/config.json.
"""
from __future__ import annotations

import argparse
import ast
import fnmatch
import hashlib
import json
import os
import posixpath
import re
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kilamu_common as kc  # noqa: E402

VERSION = 1
DEFAULT_MAX_TOKENS = 4000
MAX_FILE_BYTES = 1_000_000
SIG_MAX = 120
SKIP_DIRS = frozenset({
    ".git", "node_modules", ".venv", "venv", "env", ".env", "__pycache__", ".mypy_cache", ".pytest_cache",
    ".ruff_cache", ".tox", ".nox", "dist", "build", "out", ".next", ".nuxt", "target", "coverage", ".cache",
    ".kilamu", ".omc", "site-packages", ".gradle", ".idea", ".vscode", "vendor", ".turbo", ".parcel-cache",
})
LANGS = {
    ".py": "python", ".pyi": "python", ".ts": "typescript", ".tsx": "typescript", ".mts": "typescript",
    ".cts": "typescript", ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
    ".go": "go", ".rs": "rust", ".java": "java", ".kt": "kotlin", ".rb": "ruby", ".php": "php", ".cs": "csharp",
    ".c": "c", ".h": "c", ".cpp": "cpp", ".hpp": "cpp", ".sh": "shell", ".sql": "sql", ".md": "markdown",
    ".json": "json", ".yaml": "yaml", ".yml": "yaml", ".toml": "toml", ".html": "html", ".css": "css",
}
JS_EXTS = (".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs")
SOURCE_LANGS = frozenset({"python", "typescript", "javascript"})


# ---------------------------------------------------------------- file listing

def _gitignore_patterns(root: Path) -> list[str]:
    try:
        lines = (root / ".gitignore").read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    return [ln.strip() for ln in lines if ln.strip() and not ln.startswith(("#", "!"))]


def _ignored(rel: str, is_dir: bool, patterns: list[str]) -> bool:
    """Minimal .gitignore matching for non git directories (no negation, root .gitignore only)."""
    name = rel.rsplit("/", 1)[-1]
    for p in patterns:
        dir_only = p.endswith("/")
        p = p.strip("/")
        if dir_only and not is_dir:
            continue
        if "/" in p:
            if fnmatch.fnmatchcase(rel, p):
                return True
        elif fnmatch.fnmatchcase(name, p):
            return True
    return False


def list_files(root: Path) -> list[str]:
    """Repo relative POSIX paths of candidate files: git aware when possible, sorted."""
    paths: list[str]
    try:
        out = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            capture_output=True, timeout=30, check=False,
        )
        git_ok = out.returncode == 0
    except (OSError, subprocess.SubprocessError):
        git_ok = False
    if git_ok:
        paths = [p for p in out.stdout.decode("utf-8", "surrogateescape").split("\0") if p]
    else:
        patterns = _gitignore_patterns(root)
        paths = []
        for dirpath, dirnames, filenames in os.walk(root):
            rel_dir = Path(dirpath).relative_to(root).as_posix()
            rel_dir = "" if rel_dir == "." else rel_dir
            dirnames[:] = sorted(
                d for d in dirnames
                if d not in SKIP_DIRS and not _ignored(f"{rel_dir}/{d}".lstrip("/"), True, patterns)
            )
            for f in filenames:
                rel = f"{rel_dir}/{f}".lstrip("/")
                if not _ignored(rel, False, patterns):
                    paths.append(rel)
    keep = []
    for rel in paths:
        parts = rel.split("/")
        if any(p in SKIP_DIRS or p.endswith(".egg-info") for p in parts[:-1]):
            continue
        full = root / rel
        if full.is_symlink() or not full.is_file():
            continue
        keep.append(rel)
    return sorted(set(keep))


def _is_binary(data: bytes) -> bool:
    return b"\0" in data[:8192]


# ---------------------------------------------------------------- extraction

def _clip(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= SIG_MAX else text[: SIG_MAX - 1] + "…"


def _py_symbols(tree: ast.Module) -> tuple[list[dict[str, Any]], bool]:
    symbols: list[dict[str, Any]] = []
    has_main = False
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
            ret = f" -> {ast.unparse(node.returns)}" if node.returns else ""
            sig = f"{prefix} {node.name}({ast.unparse(node.args)}){ret}"
            symbols.append({"name": node.name, "kind": "function", "line": node.lineno, "sig": _clip(sig)})
        elif isinstance(node, ast.ClassDef):
            bases = ", ".join(ast.unparse(b) for b in node.bases)
            sig = f"class {node.name}({bases})" if bases else f"class {node.name}"
            symbols.append({"name": node.name, "kind": "class", "line": node.lineno, "sig": _clip(sig)})
        elif isinstance(node, ast.If) and "__name__" in ast.unparse(node.test) and "__main__" in ast.unparse(node.test):
            has_main = True
    return symbols, has_main


def _py_imports(tree: ast.Module) -> list[tuple[str, int, list[str]]]:
    """(module, relative level, imported names) for every import in the module."""
    found: list[tuple[str, int, list[str]]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.extend((a.name, 0, []) for a in node.names)
        elif isinstance(node, ast.ImportFrom):
            found.append((node.module or "", node.level, [a.name for a in node.names]))
    return found


_JS_SYMBOL_RES = [
    (re.compile(r"^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)"), "function"),
    (re.compile(r"^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)"), "function"),
    (re.compile(r"^export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)"), "class"),
    (re.compile(r"^(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)"), "class"),
    (re.compile(r"^export\s+(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)"), "type"),
    (re.compile(r"^export\s+(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)"), "enum"),
    (re.compile(r"^export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)"), "variable"),
]
_JS_IMPORT_RES = [
    re.compile(r"""^\s*import\s+(?:type\s+)?(?:[\w$*{}\s,]+\s+from\s+)?['"]([^'"]+)['"]""", re.M),
    re.compile(r"""^\s*export\s+(?:type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s+['"]([^'"]+)['"]""", re.M),
    re.compile(r"""\brequire\(\s*['"]([^'"]+)['"]\s*\)"""),
    re.compile(r"""\bimport\(\s*['"]([^'"]+)['"]\s*\)"""),
]


def _js_extract(text: str) -> tuple[list[dict[str, Any]], list[str]]:
    symbols: list[dict[str, Any]] = []
    for i, line in enumerate(text.splitlines(), 1):
        if not line or line[0].isspace():
            continue  # top level only
        for rx, kind in _JS_SYMBOL_RES:
            m = rx.match(line)
            if m:
                sig = line.split("{", 1)[0].rstrip(" =") if kind in ("function", "class", "type", "enum") else line.split("=", 1)[0]
                symbols.append({"name": m.group(1), "kind": kind, "line": i, "sig": _clip(sig.strip())})
                break
    specs: set[str] = set()
    for rx in _JS_IMPORT_RES:
        specs.update(m.group(1) for m in rx.finditer(text))
    return symbols, sorted(specs)


def parse_file(rel: str, data: bytes) -> dict[str, Any]:
    """Language, size, symbols and raw imports of one file. Never raises."""
    ext = posixpath.splitext(rel)[1].lower()
    lang = LANGS.get(ext, "other")
    rec: dict[str, Any] = {"lang": lang, "size": len(data), "symbols": [], "raw_imports": []}
    if lang not in SOURCE_LANGS:
        return rec
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        rec.update(unparsed=True, error="not UTF-8")
        return rec
    if lang == "python":
        try:
            tree = ast.parse(text, filename=rel)
        except (SyntaxError, ValueError, RecursionError) as e:
            line = getattr(e, "lineno", None)
            rec.update(unparsed=True, error=f"{type(e).__name__}" + (f" line {line}" if line else ""))
            return rec
        rec["symbols"], main = _py_symbols(tree)
        if main:
            rec["main_guard"] = True
        rec["raw_imports"] = [[m, lvl, names] for m, lvl, names in _py_imports(tree)]
    else:
        rec["symbols"], rec["raw_imports"] = _js_extract(text)
    return rec


# ---------------------------------------------------------------- resolution

def _resolve_py(rel: str, raw: list[Any], files: set[str]) -> set[str]:
    module, level, names = raw[0], raw[1], raw[2]
    if level:
        base = posixpath.dirname(rel)
        for _ in range(level - 1):
            base = posixpath.dirname(base)
        roots = [base]
    else:
        roots = ["", "src"]
    out: set[str] = set()
    mod_path = module.replace(".", "/") if module else ""
    for r in roots:
        stem = posixpath.join(r, mod_path) if mod_path else r
        hit = False
        for cand in (f"{stem}.py", posixpath.join(stem, "__init__.py")):
            cand = cand.lstrip("/")
            if cand in files:
                out.add(cand)
                hit = True
        for n in names:  # `from pkg import module`
            for cand in (posixpath.join(stem, f"{n}.py"), posixpath.join(stem, n, "__init__.py")):
                cand = cand.lstrip("/")
                if cand in files:
                    out.add(cand)
                    hit = True
        if hit:
            break
    out.discard(rel)
    return out


def _resolve_js(rel: str, spec: str, files: set[str]) -> str | None:
    if not spec.startswith("."):
        return None
    target = posixpath.normpath(posixpath.join(posixpath.dirname(rel), spec))
    stem, ext = posixpath.splitext(target)
    cands = [target]
    if ext in (".js", ".mjs", ".cjs", ".jsx"):  # TS ESM imports name the emitted .js file
        cands += [stem + e for e in (".ts", ".tsx", ".mts", ".cts")]
    cands += [target + e for e in JS_EXTS] + [posixpath.join(target, "index" + e) for e in JS_EXTS]
    for c in cands:
        if c in files and c != rel:
            return c
    return None


TEST_NAME = re.compile(r"(^test_.*\.py$|.*_test\.py$|.*\.(test|spec)\.[cm]?[jt]sx?$)")
TEST_DIRS = frozenset({"tests", "test", "__tests__", "spec"})


def is_test(rel: str, lang: str) -> bool:
    """Test files by name (test_x.py, x_test.py, x.test.ts, x.spec.js) or inside __tests__. Helpers in tests/ are not tests."""
    if lang not in SOURCE_LANGS:
        return False
    parts = rel.split("/")
    return bool(TEST_NAME.match(parts[-1])) or "__tests__" in parts[:-1]


def _test_stem(rel: str) -> str:
    name = rel.rsplit("/", 1)[-1]
    name = re.sub(r"\.(test|spec)(?=\.[cm]?[jt]sx?$)", "", name)
    stem = name.split(".", 1)[0]
    return re.sub(r"(^test_|_test$)", "", stem)


# ---------------------------------------------------------------- commands and entry points

def _read_json(path: Path) -> dict[str, Any]:
    try:
        v = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return v if isinstance(v, dict) else {}


def _category(name: str) -> str | None:
    n = name.lower()
    if n.startswith("test"):
        return "test"
    if n in ("typecheck", "type-check", "types", "tsc", "check-types", "mypy"):
        return "typecheck"
    if n.startswith("lint") or n in ("ruff", "eslint", "flake8"):
        return "lint"
    if n.startswith("build") or n == "compile":
        return "build"
    if n == "check":
        return "test"
    return None


def detect_commands(root: Path, files: set[str]) -> dict[str, list[dict[str, str]]]:
    cmds: dict[str, list[dict[str, str]]] = {"build": [], "lint": [], "test": [], "typecheck": []}

    def add(cat: str, command: str, source: str) -> None:
        entry = {"command": command, "source": source}
        if entry not in cmds[cat]:
            cmds[cat].append(entry)

    if "package.json" in files:
        pm = "pnpm" if "pnpm-lock.yaml" in files else "yarn" if "yarn.lock" in files else "npm"
        scripts = _read_json(root / "package.json").get("scripts")
        if isinstance(scripts, dict):
            for name in sorted(scripts):
                cat = _category(name)
                if cat:
                    add(cat, f"{pm} test" if name == "test" else f"{pm} run {name}", "package.json")
        if "tsconfig.json" in files and not cmds["typecheck"]:
            add("typecheck", "npx tsc --noEmit", "tsconfig.json")
    if "Makefile" in files:
        try:
            text = (root / "Makefile").read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
        for m in re.finditer(r"^([A-Za-z][\w.-]*)\s*:(?!=)", text, re.M):
            cat = _category(m.group(1))
            if cat:
                add(cat, f"make {m.group(1)}", "Makefile")
    pyproject: dict[str, Any] = {}
    if "pyproject.toml" in files:
        try:
            pyproject = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError, UnicodeDecodeError):
            pyproject = {}
    tool = pyproject.get("tool", {}) if isinstance(pyproject.get("tool"), dict) else {}
    if "manage.py" in files:
        add("test", "python manage.py test", "manage.py")
    if "pytest" in tool or files & {"pytest.ini", "conftest.py"} or "tox.ini" in files and "pytest" in _safe_read(root / "tox.ini"):
        add("test", "python -m pytest", "pyproject.toml" if "pytest" in tool else "pytest config")
    if "ruff" in tool or files & {"ruff.toml", ".ruff.toml"}:
        add("lint", "ruff check .", "pyproject.toml" if "ruff" in tool else "ruff.toml")
    if "mypy" in tool or "mypy.ini" in files:
        add("typecheck", "mypy .", "pyproject.toml" if "mypy" in tool else "mypy.ini")
    for cat in cmds:
        cmds[cat].sort(key=lambda e: (e["command"], e["source"]))
    return cmds


def _safe_read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def detect_entry_points(root: Path, records: dict[str, dict[str, Any]]) -> list[str]:
    files = set(records)
    found: set[str] = set()
    pkg = _read_json(root / "package.json") if "package.json" in files else {}
    targets: list[str] = []
    for key in ("main", "module"):
        if isinstance(pkg.get(key), str):
            targets.append(pkg[key])
    b = pkg.get("bin")
    targets += [b] if isinstance(b, str) else [v for v in b.values() if isinstance(v, str)] if isinstance(b, dict) else []
    for t in targets:
        t = posixpath.normpath(t)
        hit = _resolve_js("x", "./" + t, files) if not t.startswith(".") else _resolve_js("x", t, files)
        if hit or t in files:
            found.add(hit or t)
    if "pyproject.toml" in files:
        try:
            scripts = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8")).get("project", {}).get("scripts", {})
        except (OSError, tomllib.TOMLDecodeError, UnicodeDecodeError, AttributeError):
            scripts = {}
        for spec in scripts.values() if isinstance(scripts, dict) else []:
            module = str(spec).split(":", 1)[0]
            found.update(_resolve_py("x.py", [module, 0, []], files))
    for rel, rec in records.items():
        name = rel.rsplit("/", 1)[-1]
        depth = rel.count("/")
        if rec.get("main_guard") or name in ("manage.py", "__main__.py"):
            found.add(rel)
        elif (depth <= 1 or rel.split("/")[-2] == "src") and posixpath.splitext(name)[0] in ("main", "index", "app", "cli", "server") and rec["lang"] in SOURCE_LANGS and not is_test(rel, rec["lang"]):
            found.add(rel)
    return sorted(found)


# ---------------------------------------------------------------- build

def _paths(root: Path) -> tuple[Path, Path, Path]:
    state = kc.state_dir(root)
    return state / "repomap.json", state / "repomap.md", state / "repomap.cache.json"


def _git_head(root: Path) -> str:
    try:
        out = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=5, check=False)
        return out.stdout.strip() if out.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def build(root: Path, max_tokens: int = DEFAULT_MAX_TOKENS, force: bool = False) -> dict[str, Any]:
    """Regenerate the map when HEAD or the working tree changed. Returns run stats."""
    root = root.resolve()
    json_path, md_path, cache_path = _paths(root)
    cache = _read_json(cache_path) if not force else {}
    if cache.get("version") != VERSION or cache.get("max_tokens") != max_tokens:
        cache = {}
    cached_files: dict[str, Any] = cache.get("files", {}) if isinstance(cache.get("files"), dict) else {}

    rels = list_files(root)
    stats: dict[str, tuple[int, int]] = {}
    for rel in rels:
        try:
            st = (root / rel).stat()
        except OSError:
            continue
        stats[rel] = (st.st_size, st.st_mtime_ns)
    fp_src = _git_head(root) + "\n" + "\n".join(f"{r}\t{s}\t{m}" for r, (s, m) in sorted(stats.items()))
    fingerprint = hashlib.sha256(fp_src.encode("utf-8", "surrogateescape")).hexdigest()
    if not force and cache.get("fingerprint") == fingerprint and json_path.is_file() and md_path.is_file():
        n = sum(1 for v in cached_files.values() if isinstance(v, dict) and not v.get("skip"))
        return {"status": "fresh", "parsed": 0, "reused": n, "files": n}

    records: dict[str, dict[str, Any]] = {}
    new_cache: dict[str, Any] = {}
    parsed = reused = 0
    for rel, (size, mtime) in sorted(stats.items()):
        old = cached_files.get(rel)
        if isinstance(old, dict) and old.get("size") == size and old.get("mtime") == mtime:
            new_cache[rel] = old
            if not old.get("skip"):
                records[rel] = old["record"]
                reused += 1
            continue
        skip = {"size": size, "mtime": mtime, "skip": True}
        if size > MAX_FILE_BYTES:
            new_cache[rel] = skip
            continue
        try:
            data = (root / rel).read_bytes()
        except OSError:
            continue
        if _is_binary(data):
            new_cache[rel] = skip
            continue
        digest = hashlib.sha256(data).hexdigest()
        if isinstance(old, dict) and old.get("hash") == digest:
            rec = old["record"]
            reused += 1
        else:
            rec = parse_file(rel, data)
            parsed += 1
        records[rel] = rec
        new_cache[rel] = {"size": size, "mtime": mtime, "hash": digest, "record": rec}

    full = assemble(root, records)
    json_path.write_text(json.dumps(full, sort_keys=True, indent=1) + "\n", encoding="utf-8")
    md_path.write_text(render_md(full, max_tokens), encoding="utf-8")
    cache_path.write_text(json.dumps({"version": VERSION, "max_tokens": max_tokens, "fingerprint": fingerprint, "files": new_cache}, sort_keys=True), encoding="utf-8")
    return {"status": "built", "parsed": parsed, "reused": reused, "files": len(records)}


def assemble(root: Path, records: dict[str, dict[str, Any]]) -> dict[str, Any]:
    names = set(records)
    files: dict[str, Any] = {}
    imported_by: dict[str, set[str]] = {}
    for rel in sorted(records):
        rec = records[rel]
        internal: set[str] = set()
        for raw in rec.get("raw_imports", []):
            if rec["lang"] == "python":
                internal |= _resolve_py(rel, raw, names)
            else:
                hit = _resolve_js(rel, raw, names)
                if hit:
                    internal.add(hit)
        entry = {k: rec[k] for k in ("lang", "size", "symbols")}
        entry["imports"] = sorted(internal)
        if rec.get("unparsed"):
            entry["unparsed"] = True
            entry["error"] = rec.get("error", "")
        files[rel] = entry
        for dep in internal:
            imported_by.setdefault(dep, set()).add(rel)

    tests = sorted(r for r, e in files.items() if is_test(r, e["lang"]))
    test_set = set(tests)
    sources = [r for r, e in files.items() if e["lang"] in SOURCE_LANGS and r not in test_set]
    by_stem: dict[str, list[str]] = {}
    for s in sources:
        by_stem.setdefault(posixpath.splitext(s.rsplit("/", 1)[-1])[0], []).append(s)
    tests_for: dict[str, set[str]] = {}
    for t in tests:
        for dep in files[t]["imports"]:
            if dep not in test_set:
                tests_for.setdefault(dep, set()).add(t)
        cands = by_stem.get(_test_stem(t), [])
        if len(cands) > 1:
            t_parts = set(t.split("/")[:-1]) - TEST_DIRS
            narrowed = [c for c in cands if set(c.split("/")[:-1]) & t_parts]
            cands = narrowed or cands
        for c in cands:
            tests_for.setdefault(c, set()).add(t)
    return {
        "version": VERSION,
        "files": files,
        "imported_by": {k: sorted(v) for k, v in sorted(imported_by.items())},
        "tests_for": {k: sorted(v) for k, v in sorted(tests_for.items())},
        "test_files": tests,
        "entry_points": detect_entry_points(root, records),
        "commands": detect_commands(root, names),
        "unparsed": sorted(r for r, e in files.items() if e.get("unparsed")),
    }


# ---------------------------------------------------------------- compact rendering

FOOTER = "\nQuery: `kilamu-map who-imports|tests-for|symbols <file>`, `kilamu-map find <symbol>`, `kilamu-map commands`.\n"


def rank_files(full: dict[str, Any]) -> list[str]:
    """Highest value first: entry points, then most imported, then fewest path parts, then path."""
    entries = set(full["entry_points"])
    tests = set(full["test_files"])
    imp = full["imported_by"]
    cands = [r for r, e in full["files"].items() if e["lang"] in SOURCE_LANGS and r not in tests]
    return sorted(cands, key=lambda r: (r not in entries, -len(imp.get(r, [])), r.count("/"), r))


def render_md(full: dict[str, Any], max_tokens: int = DEFAULT_MAX_TOKENS) -> str:
    """Compact map within max_tokens * 4 characters. Lowest ranked content is dropped first:
    symbols of low ranked files, then their file lines; entry points and most imported files stay."""
    cap = max_tokens * 4
    files = full["files"]
    langs: dict[str, int] = {}
    for e in files.values():
        langs[e["lang"]] = langs.get(e["lang"], 0) + 1
    head = ["# Repo map", "", f"{len(files)} files: " + ", ".join(f"{k} {v}" for k, v in sorted(langs.items(), key=lambda kv: (-kv[1], kv[0]))) + "."]
    cmd_lines = [f"- {cat}: `{c['command']}` ({c['source']})" for cat in ("build", "lint", "test", "typecheck") for c in full["commands"][cat]]
    head += ["", "## Commands", *(cmd_lines or ["- none detected"])]
    head += ["", "## Entry points", *([f"- `{e}`" for e in full["entry_points"]] or ["- none detected"])]
    if full["unparsed"]:
        head += ["", "Unparsed: " + ", ".join(f"`{u}`" for u in full["unparsed"])]
    head += ["", "## Files (most imported first; ←N = imported by N files)"]
    text = "\n".join(head) + "\n"
    if len(text) + len(FOOTER) > cap:  # even the header is too big: keep it, clipped
        return text[: max(0, cap - len(FOOTER) - 2)].rstrip() + "\n…\n" + FOOTER

    ranked = rank_files(full)
    budget = cap - len(text) - len(FOOTER) - 60  # room for the omission line
    blocks: list[str] = []
    short_mode = False
    omitted = 0
    for rel in ranked:
        e = files[rel]
        n = len(full["imported_by"].get(rel, []))
        tests = full["tests_for"].get(rel, [])
        line = f"- `{rel}` ({e['lang']}" + (f", ←{n}" if n else "") + (", unparsed" if e.get("unparsed") else "") + ")"
        if tests:
            line += " tests: " + ", ".join(f"`{t}`" for t in tests[:3]) + (f" +{len(tests) - 3}" if len(tests) > 3 else "")
        full_block = line + "\n" + "".join(f"  - {s['sig']}\n" for s in e["symbols"][:12])
        if len(e["symbols"]) > 12:
            full_block += f"  - … {len(e['symbols']) - 12} more\n"
        block = line + "\n" if short_mode else full_block
        if len(block) > budget and not short_mode:
            short_mode = True
            block = line + "\n"
        if len(block) > budget:
            omitted += 1
            continue
        blocks.append(block)
        budget -= len(block)
    text += "".join(blocks)
    if omitted:
        text += f"- … {omitted} more files omitted (see repomap.json)\n"
    return text + FOOTER


# ---------------------------------------------------------------- CLI

def _env_tokens() -> int:
    """Cap for repomap.md: $KILAMU_REPOMAP_TOKENS when a positive integer, else the default."""
    raw = os.environ.get("KILAMU_REPOMAP_TOKENS", "")
    return int(raw) if raw.isdigit() and int(raw) > 0 else DEFAULT_MAX_TOKENS


def ensure(root: Path, max_tokens: int | None = None) -> dict[str, Any] | None:
    """Fresh full map for ``root``, or None when the repomap flag is off."""
    if not kc.flag_enabled("repomap", root):
        return None
    tokens = max_tokens or _env_tokens()
    build(root, tokens)
    return json.loads(_paths(root)[0].read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=None, help="project root (default: git top level of the cwd)")
    ap.add_argument("--max-tokens", type=int, default=None, help="cap for repomap.md, chars / 4 (default $KILAMU_REPOMAP_TOKENS or 4000)")
    ap.add_argument("--force", action="store_true", help="ignore the cache and reparse every file")
    args = ap.parse_args(argv)
    root = kc.project_root(args.root)
    if not kc.flag_enabled("repomap", root):
        print("repomap: disabled (features.repomap is false)", file=sys.stderr)
        return 0
    r = build(root, args.max_tokens or _env_tokens(), args.force)
    md = _paths(root)[1]
    print(f"repomap: {r['status']}, {r['files']} files, parsed {r['parsed']}, reused {r['reused']} -> {md.relative_to(root) if md.is_relative_to(root) else md}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
