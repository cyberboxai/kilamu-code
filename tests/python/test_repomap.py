"""Repo map and query helper (capability 1). Fixture repos in temp dirs; no model, no network."""
from __future__ import annotations

import io
import json
import os
import shutil
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from tests.python.helpers import FIXTURES, TempRepoCase

import repomap
import repomap_query

GOLDEN = FIXTURES / "mini.repomap.md"


class MiniRepoCase(TempRepoCase):
    def setUp(self) -> None:
        super().setUp()
        self.copy_fixture("mini")
        self.commit("fixture")

    def build(self, **kw: object) -> dict:
        return repomap.build(self.repo, **kw)  # type: ignore[arg-type]

    def full(self) -> dict:
        return json.loads((self.repo / ".kilamu/state/repomap.json").read_text())

    def md(self) -> str:
        return (self.repo / ".kilamu/state/repomap.md").read_text()


class GoldenAndDeterminism(MiniRepoCase):
    def test_compact_map_matches_golden(self) -> None:
        self.build()
        if os.environ.get("UPDATE_GOLDEN") == "1":
            GOLDEN.write_text(self.md(), encoding="utf-8")
        self.assertEqual(self.md(), GOLDEN.read_text(encoding="utf-8"))

    def test_two_runs_are_byte_identical_even_in_another_directory(self) -> None:
        self.build()
        first = (self.md(), (self.repo / ".kilamu/state/repomap.json").read_bytes())
        self.build(force=True)
        self.assertEqual(first, (self.md(), (self.repo / ".kilamu/state/repomap.json").read_bytes()))
        other = self.tmp / "clone"
        shutil.copytree(self.repo, other, ignore=shutil.ignore_patterns(".kilamu"))
        repomap.build(other)
        self.assertEqual(first[0], (other / ".kilamu/state/repomap.md").read_text())
        self.assertEqual(first[1], (other / ".kilamu/state/repomap.json").read_bytes())

    def test_compact_map_has_no_timestamp_or_absolute_path(self) -> None:
        self.build()
        self.assertNotIn(str(self.tmp), self.md())
        self.assertNotRegex(self.md(), r"20\d\d-\d\d-\d\d")
        self.assertNotIn(str(self.tmp), (self.repo / ".kilamu/state/repomap.json").read_text())


class Incremental(MiniRepoCase):
    def test_reparses_only_the_edited_file(self) -> None:
        r = self.build()
        self.assertEqual(r["status"], "built")
        self.assertEqual(r["reused"], 0)
        self.assertEqual(self.build()["status"], "fresh", "no change: nothing is regenerated")
        self.write("app/util.py", "def helper(text: str) -> str:\n    return text.strip()\n\n\ndef shout(x: str) -> str:\n    return x.upper()\n")
        r = self.build()
        self.assertEqual((r["status"], r["parsed"]), ("built", 1))
        self.assertIn("shout", [s["name"] for s in self.full()["files"]["app/util.py"]["symbols"]])

    def test_new_commit_regenerates(self) -> None:
        self.build()
        self.write("app/extra.py", "from app.core import add\n")
        self.commit("extra")
        r = self.build()
        self.assertEqual((r["status"], r["parsed"]), ("built", 1))
        self.assertIn("app/extra.py", self.full()["imported_by"]["app/core.py"])

    def test_touch_without_content_change_reuses_the_parse(self) -> None:
        self.build()
        p = self.repo / "app/core.py"
        os.utime(p, ns=(p.stat().st_atime_ns, p.stat().st_mtime_ns + 5_000_000_000))
        r = self.build()
        self.assertEqual((r["status"], r["parsed"]), ("built", 0))


class IgnoreRules(MiniRepoCase):
    def _add_noise(self) -> None:
        self.write("ignored_dir/secret.py", "x = 1\n")
        self.write("debug.log", "noise\n")
        self.write("node_modules/pkg/index.js", "module.exports = 1\n")
        self.write(".venv/lib/site.py", "x = 1\n")
        self.write("build/out.js", "x\n")
        self.write("__pycache__/m.cpython-312.pyc", "x")
        (self.repo / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n\0\0\0binary")

    def test_gitignore_and_always_skipped_dirs_and_binaries(self) -> None:
        self._add_noise()
        self.build()
        files = set(self.full()["files"])
        for bad in ("ignored_dir/secret.py", "debug.log", "node_modules/pkg/index.js", ".venv/lib/site.py", "build/out.js", "logo.png"):
            self.assertNotIn(bad, files)
        self.assertIn("app/core.py", files)
        self.assertFalse(any(f.startswith(".kilamu") for f in files))

    def test_same_rules_without_git(self) -> None:
        shutil.rmtree(self.repo / ".git")
        self._add_noise()
        self.build()
        files = set(self.full()["files"])
        self.assertNotIn("ignored_dir/secret.py", files)
        self.assertNotIn("debug.log", files)
        self.assertNotIn("node_modules/pkg/index.js", files)
        self.assertNotIn("logo.png", files)
        self.assertIn("web/src/format.ts", files)


class Extraction(MiniRepoCase):
    def test_python_and_typescript_symbols_and_imports(self) -> None:
        self.build()
        f = self.full()["files"]
        sigs = [s["sig"] for s in f["app/service.py"]["symbols"]]
        self.assertEqual(sigs, ["async def fetch(n: int=1) -> int", "def run() -> None"])
        self.assertEqual(f["app/service.py"]["imports"], ["app/__init__.py", "app/core.py", "app/util.py"])
        self.assertEqual([s["name"] for s in f["web/src/format.ts"]["symbols"]], ["Opts", "fmt", "Formatter"])
        self.assertEqual(f["web/src/index.ts"]["imports"], ["web/src/format.ts"], ".js specifier resolves to the .ts source")
        self.assertEqual(f["web/src/legacy.js"]["imports"], ["web/src/format.ts"], "require() is followed")
        self.assertEqual(f["pyproject.toml"]["lang"], "toml")
        self.assertEqual(f["pyproject.toml"]["symbols"], [])

    def test_syntax_error_file_is_recorded_not_fatal(self) -> None:
        self.build()
        full = self.full()
        self.assertEqual(full["unparsed"], ["app/broken.py"])
        self.assertEqual(full["files"]["app/broken.py"]["error"], "SyntaxError line 1")
        self.assertIn("Unparsed: `app/broken.py`", self.md())
        self.write("app/bad_bytes.py", "")
        (self.repo / "app/bad_bytes.py").write_bytes(b"x = '\xff\xfe'\n")
        self.build()
        self.assertEqual(self.full()["files"]["app/bad_bytes.py"]["error"], "not UTF-8")

    def test_test_to_source_mapping_by_imports_and_naming(self) -> None:
        self.build()
        full = self.full()
        self.assertEqual(full["tests_for"]["app/core.py"], ["tests/test_core.py"])
        self.assertEqual(full["tests_for"]["app/service.py"], ["tests/test_service.py"])
        self.assertEqual(full["tests_for"]["web/src/format.ts"], ["web/src/format.spec.ts"])
        self.assertNotIn("tests/helpers.py", full["test_files"], "a helper inside tests/ is not a test")

    def test_entry_points_and_commands(self) -> None:
        self.build()
        full = self.full()
        self.assertEqual(full["entry_points"], ["app/service.py", "main.py", "web/src/index.ts"])
        cmds = {cat: [c["command"] for c in v] for cat, v in full["commands"].items()}
        self.assertEqual(cmds["test"], ["npm test", "python -m pytest"])
        self.assertEqual(cmds["lint"], ["npm run lint", "ruff check ."])
        self.assertEqual(cmds["typecheck"], ["npm run typecheck"])
        self.assertEqual(cmds["build"], ["npm run build"])


class SizeCap(TempRepoCase):
    def test_truncation_drops_lowest_value_first(self) -> None:
        self.write("main.py", 'import hub\n\nif __name__ == "__main__":\n    hub.go()\n')
        self.write("hub.py", "def go() -> None:\n    pass\n")
        for i in range(60):
            imports = "import hub\n" + ("import mid\n" if i % 2 else "")
            self.write(f"pkg/leaf_{i:02d}.py", imports + "".join(f"def f{j}_{i}(x: int) -> int:\n    return x\n" for j in range(5)))
        self.write("mid.py", "import hub\n\ndef middle() -> int:\n    return 1\n")
        self.commit()
        for tokens in (4000, 600, 300):
            repomap.build(self.repo, max_tokens=tokens, force=True)
            md = (self.repo / ".kilamu/state/repomap.md").read_text()
            self.assertLessEqual(len(md), tokens * 4, tokens)
            self.assertIn("## Entry points\n- `main.py`", md)
            self.assertIn("- `hub.py` (python, ←62)", md, "the most imported file is kept")
        self.assertIn("- `mid.py` (python, ←30)", md)
        self.assertIn("more files omitted", md)
        self.assertNotIn("leaf_59", md, "the lowest ranked files go first")
        repomap.build(self.repo, max_tokens=600, force=True)
        md600 = (self.repo / ".kilamu/state/repomap.md").read_text()
        self.assertIn("  - def go() -> None", md600, "top files keep their symbols before low ranked files")
        self.assertNotIn("def f4_59", md600)

    def test_env_configures_the_cap(self) -> None:
        for i in range(40):
            self.write(f"m{i:02d}.py", "".join(f"def g{j}() -> None:\n    pass\n" for j in range(8)))
        os.environ["KILAMU_REPOMAP_TOKENS"] = "250"
        try:
            repomap.ensure(self.repo)
        finally:
            del os.environ["KILAMU_REPOMAP_TOKENS"]
        self.assertLessEqual(len((self.repo / ".kilamu/state/repomap.md").read_text()), 1000)


class EdgeRepos(TempRepoCase):
    def test_empty_repo(self) -> None:
        r = repomap.build(self.repo)
        self.assertEqual((r["status"], r["files"]), ("built", 0))
        md = (self.repo / ".kilamu/state/repomap.md").read_text()
        self.assertIn("0 files", md)
        self.assertIn("- none detected", md)
        self.assertEqual(repomap_query.query(self.repo, "commands", None), (0, ["no commands detected"]))

    def test_repo_without_tests(self) -> None:
        self.write("lib/a.py", "def a() -> int:\n    return 1\n")
        self.write("lib/b.py", "from lib.a import a\n")
        repomap.build(self.repo)
        full = json.loads((self.repo / ".kilamu/state/repomap.json").read_text())
        self.assertEqual((full["test_files"], full["tests_for"]), ([], {}))
        self.assertEqual(repomap_query.query(self.repo, "tests-for", "lib/a.py"), (0, ["no tests mapped to lib/a.py"]))


class Query(MiniRepoCase):
    def q(self, cmd: str, arg: str | None = None) -> tuple[int, list[str]]:
        return repomap_query.query(self.repo, cmd, arg)

    def test_outputs(self) -> None:
        self.assertEqual(self.q("who-imports", "app/core.py"), (0, ["app/service.py", "tests/test_core.py"]))
        self.assertEqual(self.q("who-imports", "main.py"), (0, ["no internal file imports main.py"]))
        self.assertEqual(self.q("tests-for", "app/core.py"), (0, ["tests/test_core.py"]))
        self.assertEqual(self.q("tests-for", str(self.repo / "web/src/format.ts")), (0, ["web/src/format.spec.ts"]), "absolute paths work")
        self.assertEqual(self.q("symbols", "app/core.py"), (0, ["4: def add(a: int, b: int) -> int", "8: class Engine"]))
        self.assertEqual(self.q("symbols", "app/broken.py"), (0, ["app/broken.py: unparsed (SyntaxError line 1)"]))
        self.assertEqual(self.q("find", "Engine"), (0, ["app/core.py:8: class Engine"]))
        self.assertEqual(self.q("find", "format"), (0, ["web/src/format.ts:7: export class Formatter"]))
        self.assertEqual(self.q("find", "zzz")[0], 1)
        self.assertEqual(self.q("symbols", "nope.py"), (1, ["not in repo map: nope.py"]))
        self.assertEqual(self.q("symbols"), (2, [repomap_query.USAGE]))
        code, lines = self.q("commands")
        self.assertEqual(code, 0)
        self.assertIn("test: python -m pytest (pyproject.toml)", lines)

    def test_cli_and_output_cap(self) -> None:
        for i in range(60):
            self.write(f"many/f{i:02d}.py", "from app.core import add\n")
        out = io.StringIO()
        with redirect_stdout(out):
            code = repomap_query.main(["--root", str(self.repo), "who-imports", "app/core.py"])
        lines = out.getvalue().splitlines()
        self.assertEqual(code, 0)
        self.assertEqual(len(lines), repomap_query.MAX_LINES)
        self.assertRegex(lines[-1], r"^… \d+ more$")


class FlagOff(MiniRepoCase):
    def test_disabled_does_nothing(self) -> None:
        self.set_features(repomap=False)
        err = io.StringIO()
        with redirect_stderr(err):
            self.assertEqual(repomap.main(["--root", str(self.repo)]), 0)
        self.assertIn("disabled", err.getvalue())
        self.assertFalse((self.repo / ".kilamu/state/repomap.json").exists())
        self.assertIsNone(repomap.ensure(self.repo))
        self.assertEqual(repomap_query.query(self.repo, "find", "add"), (0, ["repo map disabled (features.repomap is false)"]))
        self.assertFalse(Path(self.repo / ".kilamu/state/repomap.md").exists())

    def test_enabled_again_builds(self) -> None:
        self.set_features(repomap=True)
        self.assertIsNotNone(repomap.ensure(self.repo))
