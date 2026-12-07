"""Install ownership (adopted principles 9 and 14): manifest, doctor, uninstall, duplicate detection."""
from __future__ import annotations

import io
import json
import os
from contextlib import redirect_stderr, redirect_stdout

from tests.python.helpers import ROOT, TempRepoCase

import install_manifest as im


class ManifestTests(TempRepoCase):
    def setUp(self) -> None:
        super().setUp()
        self.set_features(install_manifest=True)
        self.a = self.write("tools/a.sh", "echo a\n")
        self.b = self.write("tools/b.sh", "echo b\n")
        self.user = self.write("src/user_code.py", "print('mine')\n")
        im.record(self.repo, ["tools/a.sh", str(self.b)])

    def test_record_keeps_relative_paths_and_hashes(self) -> None:
        entries = im.load(self.repo)["entries"]
        self.assertEqual([e["path"] for e in entries], ["tools/a.sh", "tools/b.sh"])
        self.assertTrue(all(len(e["sha256"]) == 64 for e in entries))

    def test_record_refuses_outside_paths_and_symlinks(self) -> None:
        outside = self.tmp / "outside.txt"
        outside.write_text("x")
        for bad in (str(outside), "../outside.txt"):
            with self.assertRaises(im.UsageError):
                im.record(self.repo, [bad])
        (self.repo / "link").symlink_to(outside)
        with self.assertRaises(im.UsageError):
            im.record(self.repo, ["link"])

    def test_doctor_reports_drift_and_missing(self) -> None:
        self.assertTrue(im.doctor(self.repo)["healthy"])
        self.a.write_text("echo changed\n")
        self.b.unlink()
        rep = im.doctor(self.repo)
        self.assertFalse(rep["healthy"])
        self.assertEqual({f["path"]: f["status"] for f in rep["files"]}, {"tools/a.sh": "drifted", "tools/b.sh": "missing"})

    def test_uninstall_removes_only_unchanged_manifest_files(self) -> None:
        self.a.write_text("echo user edited this\n")
        res = im.uninstall(self.repo)
        self.assertEqual(res["removed"], ["tools/b.sh"])
        self.assertEqual(res["kept"], ["tools/a.sh"])
        self.assertTrue(self.a.exists(), "a changed file survives without --force")
        self.assertFalse(self.b.exists())
        self.assertTrue(self.user.exists(), "files outside the manifest are never touched")
        self.assertEqual([e["path"] for e in im.load(self.repo)["entries"]], ["tools/a.sh"])
        res = im.uninstall(self.repo, force=True)
        self.assertEqual(res["removed"], ["tools/a.sh"])
        self.assertFalse(self.a.exists())
        self.assertTrue(self.user.exists())
        self.assertFalse(im.manifest_path(self.repo).exists())

    def test_dry_run_deletes_nothing(self) -> None:
        res = im.uninstall(self.repo, dry_run=True)
        self.assertEqual(sorted(res["removed"]), ["tools/a.sh", "tools/b.sh"])
        self.assertTrue(self.a.exists() and self.b.exists())
        self.assertEqual(len(im.load(self.repo)["entries"]), 2)

    def test_hand_edited_entry_outside_the_project_is_refused_not_deleted(self) -> None:
        victim = self.tmp / "victim.txt"
        victim.write_text("precious")
        data = json.loads(im.manifest_path(self.repo).read_text())
        data["entries"].append({"path": "../victim.txt", "sha256": im.sha256(victim)})
        data["entries"].append({"path": str(victim), "sha256": im.sha256(victim)})
        im.manifest_path(self.repo).write_text(json.dumps(data))
        res = im.uninstall(self.repo, force=True)
        self.assertEqual(len(res["refused"]), 2)
        self.assertTrue(victim.exists())

    def test_a_file_replaced_by_a_symlink_is_not_followed(self) -> None:
        target = self.tmp / "target.txt"
        target.write_text("echo a\n")
        self.a.unlink()
        self.a.symlink_to(target)
        for force in (False, True):
            res = im.uninstall(self.repo, force=force)
            self.assertNotIn("tools/a.sh", res["removed"])
            self.assertIn("tools/a.sh", res["refused"], "it now resolves outside the project")
            self.assertTrue(target.exists() and self.a.is_symlink())
        inner = self.write("tools/inner.sh", "echo a\n")
        self.a.unlink()
        self.a.symlink_to(inner)
        res = im.uninstall(self.repo, force=True)
        self.assertNotIn("tools/a.sh", res["removed"])
        self.assertTrue(inner.exists(), "a symlink is never followed to delete its target")

    def test_record_init_and_forget(self) -> None:
        d = self.repo / ".kilamu"
        (d / ".gitignore").write_text("*\n")
        added = im.record_init(self.repo)
        self.assertEqual({e["path"] for e in added}, {".kilamu/config.json", ".kilamu/.gitignore"})
        self.assertEqual(im.forget(self.repo, ["tools/a.sh"]), 1)
        self.assertTrue(self.a.exists())

    def test_corrupt_manifest_is_a_usage_error(self) -> None:
        im.manifest_path(self.repo).write_text("{")
        with self.assertRaises(im.UsageError):
            im.uninstall(self.repo)


class DuplicateTests(TempRepoCase):
    def test_second_registration_of_kilamu_hooks_skills_and_agents(self) -> None:
        settings = {"hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": "/opt/old-kilamu/hooks/guard.sh"},
            {"type": "command", "command": "npx prettier --check ."}]}],
            "SessionStart": [{"hooks": [{"type": "command", "command": "\"/x/kilamu/bin/kilamu\" hook session-start"}]}]}}
        self.write(".claude/settings.json", json.dumps(settings))
        self.write(".claude/settings.local.json", json.dumps({"hooks": {"PreToolUse": [{"hooks": [{"command": "sh ./vendor/kilamu/hooks/guard.sh"}]}]}}))
        self.write(".claude/skills/orchestrate/SKILL.md", "---\nname: orchestrate\n---\n")
        self.write(".claude/skills/my-own/SKILL.md", "---\nname: my-own\n---\n")
        self.write(".claude/agents/verifier.md", "---\nname: verifier\n---\n")
        self.write(".claude/agents/helper.md", "---\nname: helper\n---\n")
        found = im.duplicates(self.repo, ROOT)
        names = sorted((d["kind"], d["name"]) for d in found)
        self.assertEqual(names, [("agent", "verifier"), ("hook", "PreToolUse:guard"), ("hook", "PreToolUse:guard"),
                                 ("hook", "SessionStart:session-start"), ("skill", "orchestrate")])
        self.assertTrue(any("also registered in .claude/settings.json" in d["detail"] for d in found))

    def test_clean_project_has_no_duplicates(self) -> None:
        self.write(".claude/settings.json", json.dumps({"hooks": {"PreToolUse": [{"hooks": [{"command": "./scripts/lint.sh"}]}]}}))
        self.assertEqual(im.duplicates(self.repo, ROOT), [])

    def test_doctor_is_unhealthy_with_duplicates(self) -> None:
        self.write(".claude/agents/architect.md", "---\nname: architect\n---\n")
        os.environ["CLAUDE_PLUGIN_ROOT"] = str(ROOT)
        try:
            self.assertFalse(im.doctor(self.repo)["healthy"])
        finally:
            os.environ.pop("CLAUDE_PLUGIN_ROOT", None)


class CliTests(TempRepoCase):
    def test_off_by_default_and_writes_nothing(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        self.write("x.txt", "x")
        with redirect_stderr(io.StringIO()):
            self.assertEqual(im.main(["record", "x.txt"]), 3)
        self.assertFalse((self.repo / ".kilamu").exists())

    def test_cli_exit_codes(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        self.set_features(install_manifest=True)
        self.write("x.txt", "x")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(im.main(["record", "x.txt"]), 0)
            self.assertEqual(im.main(["doctor"]), 0)
        (self.repo / "x.txt").write_text("y")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(im.main(["doctor"]), 1)
            self.assertEqual(im.main(["uninstall"]), 1)
        self.assertTrue((self.repo / "x.txt").exists())
