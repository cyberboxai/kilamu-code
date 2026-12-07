"""Fresh-context review (adopted principle 7): deterministic bundle, no author notes, verdict validation."""
from __future__ import annotations

import io
import json
import os
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from tests.python.helpers import ROOT, TempRepoCase, git

import review_bundle as rb

CRITERIA = ["slugify lowercases its input", "tests cover empty strings"]


class BundleTests(TempRepoCase):
    def setUp(self) -> None:
        super().setUp()
        self.set_features(fresh_review=True)
        self.write("src/slug.py", "def slugify(s):\n    return s\n")
        self.write("PROGRESS.md", "start\n")
        self.commit("base")
        self.base = git(self.repo, "rev-parse", "HEAD").strip()
        self.write("src/slug.py", "def slugify(s):\n    return s.lower()\n")
        self.write("tests/test_slug.py", "from src.slug import slugify\nassert slugify('') == ''\n")
        self.write("PROGRESS.md", "I think this is fine because I was careful. AUTHOR-REASONING\n")
        self.write("NOTES.md", "AUTHOR-NOTE: skip the edge cases\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "COMMIT-MESSAGE-REASONING: trust me")

    def bundle(self, **kw):
        return rb.build(self.repo, self.base, kw.get("head", "HEAD"), kw.get("criteria", CRITERIA), kw.get("author", "developer"))

    def test_bundle_holds_diff_criteria_and_changed_files_only(self) -> None:
        text, meta = self.bundle()
        self.assertEqual(meta["files"], ["src/slug.py", "tests/test_slug.py"])
        self.assertIn("C1: slugify lowercases its input", text)
        self.assertIn("+    return s.lower()", text)
        self.assertIn("### tests/test_slug.py", text)
        for leak in ("AUTHOR-REASONING", "AUTHOR-NOTE", "COMMIT-MESSAGE-REASONING", "PROGRESS.md", "NOTES.md"):
            self.assertNotIn(leak, text, leak)

    def test_bundle_is_deterministic(self) -> None:
        a, ma = self.bundle()
        b, mb = self.bundle()
        self.assertEqual(a, b)
        self.assertEqual(ma, mb)

    def test_worktree_mode_includes_untracked_files_and_redacts_secrets(self) -> None:
        self.write("src/new.py", "TOKEN = 'ghp_" + "a" * 36 + "'\n")
        text, meta = rb.build(self.repo, "HEAD", None, CRITERIA, "developer")
        self.assertIn("src/new.py", meta["files"])
        self.assertNotIn("ghp_" + "a" * 36, text)

    def test_criteria_are_required(self) -> None:
        with self.assertRaises(rb.UsageError):
            rb.read_criteria([], None)
        f = self.write("crit.md", "- one\n- two\n")
        self.assertEqual(rb.read_criteria([], str(f)), ["one", "two"])


class VerdictTests(TempRepoCase):
    META = {"bundleSha256": "abc", "author": "developer", "criteria": ["C1", "C2"]}

    def verdict(self, **over):
        v = {"bundleSha256": "abc", "reviewer": "verifier", "verdict": "APPROVE",
             "criteria": [{"id": "C1", "status": "MET", "evidence": "src/slug.py:2"},
                          {"id": "C2", "status": "MET", "evidence": "tests/test_slug.py:2"}],
             "findings": []}
        v.update(over)
        return v

    def test_a_good_verdict_is_valid(self) -> None:
        self.assertEqual(rb.validate(self.verdict(), self.META), [])

    def test_the_author_cannot_review_their_own_work(self) -> None:
        for name in ("developer", "Developer", " DEVELOPER", "de-veloper"):
            errs = rb.validate(self.verdict(reviewer=name), self.META)
            self.assertTrue(any("author" in e for e in errs), name)

    def test_approve_needs_every_criterion_met_and_no_high_finding(self) -> None:
        v = self.verdict()
        v["criteria"][1]["status"] = "UNCLEAR"
        self.assertTrue(rb.validate(v, self.META))
        v = self.verdict(findings=[{"severity": "high", "file": "a", "summary": "sql injection"}])
        self.assertTrue(any("high" in e for e in rb.validate(v, self.META)))
        v["verdict"] = "REQUEST_CHANGES"
        self.assertEqual(rb.validate(v, self.META), [])

    def test_every_criterion_answered_once_with_evidence(self) -> None:
        for verdict in ("APPROVE", "REQUEST_CHANGES", "REJECT"):
            v = self.verdict(verdict=verdict)
            v["criteria"] = v["criteria"][:1]
            self.assertTrue(any("exactly" in e for e in rb.validate(v, self.META)), verdict)
        v = self.verdict()
        v["criteria"].append({"id": "C1", "status": "MET", "evidence": "x"})
        self.assertTrue(rb.validate(v, self.META))
        v = self.verdict()
        v["criteria"][0]["evidence"] = " "
        self.assertTrue(rb.validate(v, self.META))

    def test_wrong_bundle_or_changed_bundle_is_rejected(self) -> None:
        self.assertTrue(rb.validate(self.verdict(bundleSha256="other"), self.META))
        self.assertTrue(any("no longer matches" in e for e in rb.validate(self.verdict(), self.META, "edited bundle")))

    def test_malformed_verdicts(self) -> None:
        for bad in ([], "APPROVE", self.verdict(verdict="LGTM"), self.verdict(criteria="all good"),
                    self.verdict(findings=[{"severity": "critical", "summary": "x"}]), self.verdict(reviewer="")):
            self.assertTrue(rb.validate(bad, self.META), bad)


class ReviewerDefinitionTests(TempRepoCase):
    def test_reviewer_agents_are_read_only(self) -> None:
        self.assertEqual(rb.reviewer_tool_problems(ROOT / "agents"), [])

    def test_a_reviewer_with_write_tools_is_reported(self) -> None:
        d = self.tmp / "agents"
        d.mkdir()
        for name in rb.READ_ONLY_REVIEWERS:
            (d / f"{name}.md").write_text("---\nname: x\ntools: Read, Grep\n---\n")
        (d / "verifier.md").write_text("---\nname: verifier\ntools: Read, Edit, Bash\n---\n")
        (d / "architect.md").write_text("---\nname: architect\n---\n")
        problems = rb.reviewer_tool_problems(d)
        self.assertTrue(any("verifier: grants Edit" in p for p in problems))
        self.assertTrue(any("architect: no tools line" in p for p in problems))


class CliTests(TempRepoCase):
    def test_off_by_default(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        with redirect_stderr(io.StringIO()):
            self.assertEqual(rb.main(["validate", "v.json", "--bundle", "b"]), 3)

    def test_build_then_validate_end_to_end(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        self.set_features(fresh_review=True)
        self.write("a.py", "x = 1\n")
        self.commit("base")
        self.write("a.py", "x = 2\n")
        out = self.tmp / "bundle"
        with redirect_stdout(io.StringIO()):
            self.assertEqual(rb.main(["build", "--base", "HEAD", "--criterion", "x is 2", "--author", "developer", "--out", str(out)]), 0)
        meta = json.loads((out / "bundle.json").read_text())
        v = {"bundleSha256": meta["bundleSha256"], "reviewer": "verifier", "verdict": "APPROVE",
             "criteria": [{"id": "C1", "status": "MET", "evidence": "a.py:1"}], "findings": []}
        vf = self.tmp / "v.json"
        vf.write_text(json.dumps(v))
        with redirect_stdout(io.StringIO()):
            self.assertEqual(rb.main(["validate", str(vf), "--bundle", str(out)]), 0)
        v["reviewer"] = "developer"
        vf.write_text(json.dumps(v))
        with redirect_stdout(io.StringIO()):
            self.assertEqual(rb.main(["validate", str(vf), "--bundle", str(out)]), 1)
        vf.write_text("{not json")
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(rb.main(["validate", str(vf), "--bundle", str(out)]), 1)
