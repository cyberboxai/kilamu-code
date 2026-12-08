"""Evidence gate (adopted principle 1 and 2): done only from a ledger with passing evidence per criterion."""
from __future__ import annotations

import io
import json
import os
import subprocess
import sys
from contextlib import redirect_stderr, redirect_stdout

from tests.python.helpers import ROOT, TempRepoCase

import evidence_gate as eg

PASS = f"{sys.executable} -c 'raise SystemExit(0)'"
FAIL = f"{sys.executable} -c 'raise SystemExit(1)'"


class EvidenceGateTests(TempRepoCase):
    def setUp(self) -> None:
        super().setUp()
        self.set_features(evidence_gate=True)

    def goal(self, *specs: str, name: str = "g1") -> None:
        eg.cmd_init(self.repo, name, "ship the feature", list(specs))

    def test_gate_refuses_until_every_criterion_has_passing_evidence(self) -> None:
        self.goal(f"tests:test={PASS}", f"types:typecheck={PASS}")
        code, res = eg.cmd_gate(self.repo, "g1")
        self.assertEqual(code, eg.EXIT_REFUSED)
        self.assertEqual({r["status"] for r in res["criteria"]}, {"MISSING"})
        eg.cmd_run(self.repo, "g1", "tests")
        code, res = eg.cmd_gate(self.repo, "g1")
        self.assertEqual(code, eg.EXIT_REFUSED, "one criterion still has no evidence")
        eg.cmd_run(self.repo, "g1", "types")
        code, res = eg.cmd_gate(self.repo, "g1")
        self.assertEqual(code, 0)
        self.assertTrue(res["done"])

    def test_every_run_records_command_exit_code_timestamp_and_log(self) -> None:
        self.goal(f"lint:lint={FAIL}")
        code, ev = eg.cmd_run(self.repo, "g1", "lint")
        self.assertEqual(code, 0)
        for key in ("command", "exitCode", "ts", "logPath", "logSha256"):
            self.assertIn(key, ev)
        self.assertEqual(ev["exitCode"], 1)
        self.assertTrue((self.repo / ev["logPath"]).is_file())
        code, res = eg.cmd_gate(self.repo, "g1")
        self.assertEqual((code, res["criteria"][0]["status"]), (eg.EXIT_REFUSED, "FAIL"))

    def test_latest_run_counts_so_a_later_failure_reopens_the_gate(self) -> None:
        script = self.write("flip.py", "import pathlib,sys\np=pathlib.Path('state');n=int(p.read_text()) if p.exists() else 0\np.write_text(str(n+1));sys.exit(0 if n==0 else 1)\n")
        self.goal(f"t:test={sys.executable} {script}")
        eg.cmd_run(self.repo, "g1", "t")
        self.assertEqual(eg.cmd_gate(self.repo, "g1")[0], 0)
        eg.cmd_run(self.repo, "g1", "t")
        code, res = eg.cmd_gate(self.repo, "g1")
        self.assertEqual(code, eg.EXIT_REFUSED)
        self.assertFalse(res["done"], "done is recomputed from the latest evidence")

    def test_runs_are_capped(self) -> None:
        cfg = self.repo / ".kilamu" / "config.json"
        cfg.write_text(json.dumps({"version": 1, "features": {"evidence_gate": True}, "policies": {"evidenceMaxRuns": 2}}))
        self.goal(f"t:test={FAIL}")
        self.assertEqual(eg.cmd_run(self.repo, "g1", "t")[0], 0)
        self.assertEqual(eg.cmd_run(self.repo, "g1", "t")[0], 0)
        code, ev = eg.cmd_run(self.repo, "g1", "t")
        self.assertEqual(code, eg.EXIT_CAP)
        self.assertIn("cap", ev["error"])
        self.assertEqual(len(eg.runs_for(eg.read_ledger(self.repo, "g1"), "t")), 2)

    def test_a_changed_or_deleted_log_is_not_evidence(self) -> None:
        self.goal(f"t:test={PASS}")
        _, ev = eg.cmd_run(self.repo, "g1", "t")
        (self.repo / ev["logPath"]).write_text("all good, trust me\n")
        code, res = eg.cmd_gate(self.repo, "g1")
        self.assertEqual((code, res["criteria"][0]["status"]), (eg.EXIT_REFUSED, "TAMPERED"))
        (self.repo / ev["logPath"]).unlink()
        self.assertEqual(eg.cmd_gate(self.repo, "g1")[0], eg.EXIT_REFUSED)

    def test_report_reads_done_only_from_the_ledger(self) -> None:
        self.goal(f"t:test={PASS}")
        eg.cmd_run(self.repo, "g1", "t")
        self.assertFalse(eg.evaluate(self.repo, "g1")["done"], "passing evidence without a gate run is not done")
        eg.cmd_gate(self.repo, "g1")
        self.assertTrue(eg.evaluate(self.repo, "g1")["done"])

    def test_commands_never_run_in_a_shell_and_output_is_redacted(self) -> None:
        marker = self.repo / "pwned"
        self.goal(f"t:test=echo AKIAABCDEFGHIJKLMNOP ; touch {marker}")
        _, ev = eg.cmd_run(self.repo, "g1", "t")
        self.assertFalse(marker.exists(), "';' must be an argument, not a shell separator")
        self.assertNotIn("AKIAABCDEFGHIJKLMNOP", (self.repo / ev["logPath"]).read_text())

    def test_invalid_input_is_rejected(self) -> None:
        for specs in ([], ["noequals"], ["x:weird=true"], ["../x=true"], [f"a={PASS}", f"a={PASS}"]):
            with self.assertRaises(eg.UsageError, msg=specs):
                eg.cmd_init(self.repo, "g2", "x", specs)
        with self.assertRaises(eg.UsageError):
            eg.goal_dir(self.repo, "../escape")
        self.goal(f"t:test={PASS}")
        with self.assertRaises(eg.UsageError):
            self.goal(f"t:test={PASS}")

    def test_checkpoints_are_recorded_and_redacted(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        self.goal(f"t:test={PASS}")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(eg.main(["checkpoint", "g1", "--note", "api_key=supersecretvalue123 step 1 done"]), 0)
        cps = [e for e in eg.read_ledger(self.repo, "g1") if e["event"] == "checkpoint"]
        self.assertEqual(len(cps), 1)
        self.assertNotIn("supersecretvalue123", cps[0]["note"])


class DisabledTests(TempRepoCase):
    def test_off_by_default_and_never_reports_a_pass(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        err = io.StringIO()
        with redirect_stderr(err):
            self.assertEqual(eg.main(["gate", "g1"]), 3)
        self.assertIn("evidence_gate is off", err.getvalue())
        self.assertFalse((self.repo / ".kilamu" / "state").exists(), "a disabled gate writes nothing")

    def test_shim_runs_the_script(self) -> None:
        env = {**os.environ, "CLAUDE_PROJECT_DIR": str(self.repo)}
        out = subprocess.run([str(ROOT / "bin" / "kilamu-evidence"), "report", "g1"], capture_output=True, text=True, env=env, check=False)
        self.assertEqual(out.returncode, 3, out.stderr)
