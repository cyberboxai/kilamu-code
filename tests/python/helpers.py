"""Shared fixtures for the Python capability tests: temp git repos and an isolated environment. No network, no model."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

ISOLATED_VARS = ("KILAMU_DATA_DIR", "CLAUDE_PROJECT_DIR", "KILAMU_CONFIG_HOME", "XDG_CONFIG_HOME")


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=True).stdout


class TempRepoCase(unittest.TestCase):
    """Each test gets a fresh git repo in a temp dir and a private user config dir."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="kilamu-py-")).resolve()
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        self._env = {k: os.environ.get(k) for k in ISOLATED_VARS}
        for k in ISOLATED_VARS:
            os.environ.pop(k, None)
        os.environ["KILAMU_CONFIG_HOME"] = str(self.tmp / "user-config")
        git(self.repo, "init", "-q")
        git(self.repo, "config", "user.email", "test@example.invalid")
        git(self.repo, "config", "user.name", "Kilamu Test")

    def tearDown(self) -> None:
        for k, v in self._env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, rel: str, text: str) -> Path:
        p = self.repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        return p

    def copy_fixture(self, name: str) -> None:
        shutil.copytree(FIXTURES / name, self.repo, dirs_exist_ok=True)

    def commit(self, msg: str = "c") -> None:
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", msg)

    def set_features(self, **flags: bool) -> None:
        import json
        d = self.repo / ".kilamu"
        d.mkdir(exist_ok=True)
        (d / "config.json").write_text(json.dumps({"version": 1, "features": flags}), encoding="utf-8")

    def trust(self) -> None:
        """Register the repo's data dir the way `kilamu init` does (token + user-scope entry)."""
        import hashlib
        import json
        d = self.repo / ".kilamu"
        d.mkdir(exist_ok=True)
        token = "t" * 64
        (d / ".trust-token").write_text(token + "\n", encoding="utf-8")
        cfg = Path(os.environ["KILAMU_CONFIG_HOME"])
        cfg.mkdir(parents=True, exist_ok=True)
        entry = {"path": os.path.realpath(d), "tokenHash": hashlib.sha256(token.encode()).hexdigest(), "trustedAt": "x"}
        (cfg / "trusted-projects.json").write_text(json.dumps({"entries": [entry]}), encoding="utf-8")
