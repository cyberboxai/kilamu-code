"""Shared helpers for Kilamu Code's Python capability scripts (standard library only).

Every capability reads its switch from ``<data dir>/config.json`` under ``features``
(``repomap``, ``checks_hook``, ``triage``, ``compact_output``; all default true). The data
dir is ``$KILAMU_DATA_DIR`` or ``<project>/.kilamu``, the same rule as the TypeScript engine
and the shell hooks.
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import subprocess
from pathlib import Path
from typing import Any

FLAGS = ("repomap", "checks_hook", "triage", "compact_output")


def project_root(start: str | os.PathLike[str] | None = None) -> Path:
    """Project root: git top level of ``start``; without ``start``, $CLAUDE_PROJECT_DIR or the cwd's top level."""
    if start is None and os.environ.get("CLAUDE_PROJECT_DIR"):
        return Path(os.environ["CLAUDE_PROJECT_DIR"]).resolve()
    base = Path(start if start is not None else os.getcwd()).resolve()
    if base.is_file():
        base = base.parent
    try:
        out = subprocess.run(
            ["git", "-C", str(base), "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, timeout=5, check=False,
        )
        if out.returncode == 0 and out.stdout.strip():
            return Path(out.stdout.strip()).resolve()
    except (OSError, subprocess.SubprocessError):
        pass
    return base


def data_dir(root: Path) -> Path:
    env = os.environ.get("KILAMU_DATA_DIR")
    return Path(env).resolve() if env else root / ".kilamu"


def load_config(root: Path) -> dict[str, Any]:
    """The project config, or {} when missing or unreadable (callers fall back to defaults)."""
    try:
        raw = json.loads((data_dir(root) / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return raw if isinstance(raw, dict) else {}


def flag_enabled(name: str, root: Path) -> bool:
    """``features.<name>`` from the project config; true unless explicitly set to false."""
    if name not in FLAGS:
        raise ValueError(f"unknown capability flag: {name}")
    features = load_config(root).get("features")
    if isinstance(features, dict) and features.get(name) is False:
        return False
    return True


def _user_config_dir() -> Path:
    if os.environ.get("KILAMU_CONFIG_HOME"):
        return Path(os.environ["KILAMU_CONFIG_HOME"]).resolve()
    xdg = os.environ.get("XDG_CONFIG_HOME")
    return (Path(xdg).resolve() if xdg else Path.home() / ".config") / "kilamu-code"


def is_trusted(root: Path) -> bool:
    """Same rule as src/core/trust.ts: the data dir's realpath and token hash are in the user-scope trust file."""
    d = data_dir(root)
    try:
        if d.is_symlink() or not d.is_dir():
            return False
        token_file = d / ".trust-token"
        if token_file.is_symlink() or not token_file.is_file():
            return False
        token = token_file.read_text(encoding="utf-8").strip()
        if not token:
            return False
        entries = json.loads((_user_config_dir() / "trusted-projects.json").read_text(encoding="utf-8")).get("entries")
    except (OSError, ValueError, AttributeError):
        return False
    if not isinstance(entries, list):
        return False
    real = os.path.realpath(d)
    digest = hashlib.sha256(token.encode("utf-8")).hexdigest()
    return any(isinstance(e, dict) and e.get("path") == real and e.get("tokenHash") == digest for e in entries)


def state_dir(root: Path, *sub: str) -> Path:
    """Create and return ``<data dir>/state/<sub...>``, refusing symlinked components (no redirected writes)."""
    d = data_dir(root)
    created = not d.exists()
    path = d
    for part in ("state", *sub):
        if path.is_symlink():
            raise OSError(f"refusing symlinked directory: {path}")
        path = path / part
    if path.is_symlink():
        raise OSError(f"refusing symlinked directory: {path}")
    path.mkdir(parents=True, exist_ok=True)
    ignore = d / ".gitignore"
    if created and not ignore.exists():
        ignore.write_text("*\n", encoding="utf-8")  # same content as `kilamu init`: nothing in it is committed
    return path


def log_hook_error(root: Path | None, where: str, error: BaseException | str) -> None:
    """Append one line to state/logs/hook-errors.log. Never raises: hooks fail open."""
    try:
        logs = state_dir(root or project_root(), "logs")
        stamp = _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        text = str(error).replace("\n", " ")[:500]
        with open(logs / "hook-errors.log", "a", encoding="utf-8") as f:
            f.write(f"{stamp} {where}: {type(error).__name__ if isinstance(error, BaseException) else 'error'}: {text}\n")
    except Exception:  # noqa: BLE001  (failing open is the contract)
        pass


def estimate_tokens(text: str) -> int:
    """Local estimate used across Kilamu: characters divided by 4, rounded up."""
    return (len(text) + 3) // 4
