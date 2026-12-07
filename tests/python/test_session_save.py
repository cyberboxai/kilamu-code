"""Session save and resume (adopted principles 11 and 5): deterministic, redacted, local, budgeted."""
from __future__ import annotations

import io
import json
import os
import sys
from contextlib import redirect_stderr, redirect_stdout

from tests.python.helpers import TempRepoCase

import evidence_gate as eg
import session_save as ss

SECRET = "ghp_" + "c" * 36


class SessionTests(TempRepoCase):
    def setUp(self) -> None:
        super().setUp()
        self.set_features(session_save=True, evidence_gate=True)
        (self.repo / ".kilamu" / ".gitignore").write_text("*\n")
        self.write("src/a.py", "a = 1\n")
        self.commit("base")
        self.write("src/a.py", "a = 2\n")
        self.write("src/b.py", "b = 1\n")

    def save(self, **kw):
        return ss.save(self.repo, kw.pop("name", "s1"), **kw)

    def test_summary_has_goal_decisions_changed_files_checks_and_open_items(self) -> None:
        eg.cmd_init(self.repo, "g1", "add b", [f"t:test={sys.executable} -c 'raise SystemExit(0)'",
                                              f"l:lint={sys.executable} -c 'raise SystemExit(1)'", "x:build=true"])
        eg.cmd_run(self.repo, "g1", "t")
        eg.cmd_run(self.repo, "g1", "l")
        eg.append(self.repo, "g1", {"event": "checkpoint", "ts": "t", "note": "chose sqlite over files"})
        md = self.save(goal="finish b", decisions=["keep the API stable"], open_items=["docs"]).read_text()
        for expected in ("finish b", "g1: add b", "keep the API stable", "chose sqlite over files", "src/a.py",
                         "src/b.py", "g1/t: `", "exit 0", "g1/l: last run failed (exit 1)", "g1/x: no evidence yet", "- docs"):
            self.assertIn(expected, md, expected)
        self.assertIn("may contain prompt text", md)

    def test_deterministic(self) -> None:
        a = self.save(name="a", goal="g").read_text()
        b = self.save(name="b", goal="g").read_text()
        self.assertEqual(a, b)

    def test_secrets_are_redacted_in_every_field(self) -> None:
        path = self.save(goal=f"use {SECRET}", decisions=[f"token={SECRET}"], open_items=[f"rotate {SECRET}"])
        for f in (path, path.with_suffix(".json")):
            self.assertNotIn(SECRET, f.read_text(), f.name)

    def test_state_stays_in_the_ignored_project_data_dir(self) -> None:
        path = self.save()
        self.assertTrue(path.is_relative_to(self.repo / ".kilamu" / "state" / "sessions"))
        from tests.python.helpers import git
        self.assertNotIn(".kilamu", git(self.repo, "status", "--porcelain"))

    def test_resume_loads_only_the_summary_and_the_plan(self) -> None:
        self.save(goal="ship b")
        (self.repo / ".kilamu" / "cache").mkdir()
        (self.repo / ".kilamu" / "cache" / "plan.json").write_text(json.dumps({"objective": "ship b", "key": SECRET}))
        (self.repo / ".kilamu" / "state" / "transcript.jsonl").write_text("SHOULD-NOT-LOAD\n")
        out = ss.resume(self.repo, None)
        self.assertIn("ship b", out)
        self.assertIn("## Plan", out)
        self.assertNotIn("SHOULD-NOT-LOAD", out)
        self.assertNotIn(SECRET, out)

    def test_summary_respects_the_budget(self) -> None:
        md = self.save(decisions=[f"decision {i} " + "x" * 200 for i in range(200)]).read_text()
        self.assertLessEqual(len(md), ss.MAX_SUMMARY_CHARS + 60)
        self.assertIn("truncated", md)

    def test_bad_names_and_missing_sessions(self) -> None:
        with self.assertRaises(ss.UsageError):
            self.save(name="../escape")
        with self.assertRaises(ss.UsageError):
            ss.resume(self.repo, None)
        self.save(name="real")
        (self.repo / ".kilamu" / "state" / "outside.md").write_text("NOT A SESSION\n")
        with self.assertRaises(ss.UsageError):
            ss.resume(self.repo, "../outside")
        with self.assertRaises(ss.UsageError):
            self.save(base="no-such-ref")


class CliTests(TempRepoCase):
    def test_off_by_default(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        with redirect_stderr(io.StringIO()):
            self.assertEqual(ss.main(["save"]), 3)
        self.assertFalse((self.repo / ".kilamu").exists())

    def test_save_then_resume(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        self.set_features(session_save=True)
        self.write("a.txt", "a")
        self.commit()
        with redirect_stdout(io.StringIO()) as out:
            self.assertEqual(ss.main(["save", "--goal", "do x"]), 0)
        self.assertIn("may contain prompt text", out.getvalue())
        with redirect_stdout(io.StringIO()) as out:
            self.assertEqual(ss.main(["resume"]), 0)
        self.assertIn("do x", out.getvalue())
