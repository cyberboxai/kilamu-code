"""Compact output library and runner (capability 4). Fixtures and generated logs; no model, no network."""
from __future__ import annotations

import io
import os
import random
import subprocess
from contextlib import redirect_stdout
from pathlib import Path

from tests.python.helpers import FIXTURES, ROOT, TempRepoCase

import compact_output as co

OUT = FIXTURES / "outputs"


def fixture(name: str) -> str:
    return (OUT / name).read_text(encoding="utf-8")


def within_cap(text: str) -> bool:
    lines = text.split("\n")
    return len(lines) <= co.MAX_LINES and sum(len(x) + 1 for x in lines) <= co.MAX_CHARS


class FixtureOutputs(TempRepoCase):
    def test_pytest_failure_keeps_test_name_assertion_and_summary(self) -> None:
        r = co.compress(fixture("pytest_fail.txt"))
        self.assertTrue(within_cap(r.text))
        for must in ("tests/test_calc.py::test_divide FAILED", "E       assert 2.5 == 3", "tests/test_calc.py:12: AssertionError",
                     "FAILED tests/test_calc.py::test_divide - assert 2.5 == 3", "1 failed, 119 passed in 3.21s"):
            self.assertIn(must, r.text)
        self.assertNotIn("test_mod050.py", r.text)
        self.assertGreater(r.removed, 80)
        self.assertEqual(r.errors_omitted, 0)

    def test_npm_test_output(self) -> None:
        r = co.compress(fixture("npm_test.txt"))
        self.assertTrue(within_cap(r.text))
        for must in ("× fmt trims input", "FAIL  src/format.test.ts > fmt trims input", "AssertionError: expected 'a ' to be 'a'",
                     "Test Files  1 failed | 90 passed (91)", "Tests  1 failed | 361 passed (362)", "npm ERR! Test failed."):
            self.assertIn(must, r.text)

    def test_tsc_errors(self) -> None:
        r = co.compress(fixture("tsc_errors.txt"))
        for must in ("src/api/user.ts(14,7): error TS2322", "src/api/order.ts(3,10): error TS2305", "src/ui/view.tsx(88,1): error TS1005", "Found 3 errors in 3 files."):
            self.assertIn(must, r.text)
        self.assertTrue(within_cap(r.text))
        self.assertLess(r.lines_out, 30)

    def test_stack_traces_drop_dependency_frames_keep_project_frames(self) -> None:
        r = co.compress(fixture("stack_deps.txt"))
        t = r.text
        for must in ('File "/work/proj/app/main.py", line 40', 'File "/work/proj/app/service.py", line 12',
                     "ConnectionRefusedNope: [Errno 111] connection refused to db", "at getUser (/work/web/src/users.ts:21:15)",
                     "at main (/work/web/src/index.ts:8:3)", "TypeError: Cannot read properties of undefined"):
            self.assertIn(must, t)
        for gone in ("site-packages", "node_modules", "node:internal"):
            self.assertNotIn(gone, t)
        self.assertIn("… 3 dependency frames omitted", t)
        self.assertIn("… 3 dependency frames omitted", t.split("TypeError")[1])

    def test_very_long_build_log_is_capped(self) -> None:
        log = "\n".join(f"[{i:05d}] compiling unit_{i}.c -> unit_{i}.o" for i in range(20_000))
        log += "\nld: error: undefined reference to `main'\nmake: *** [all] Error 1\n"
        r = co.compress(log)
        self.assertTrue(within_cap(r.text))
        self.assertIn("ld: error: undefined reference to `main'", r.text)
        self.assertIn("make: *** [all] Error 1", r.text)
        self.assertEqual(r.lines_in, 20_002)

    def test_carriage_return_progress_bars_collapse(self) -> None:
        bar = "".join(f"\rDownloading [{'#' * (i // 5):<20}] {i}%" for i in range(101))
        text = "start\n" + bar + "\n" + "\n".join(f"step {i}" for i in range(100)) + "\ndone\n"
        r = co.compress(text)
        self.assertIn("Downloading [####################] 100%", r.text)
        self.assertNotIn("\r", r.text)
        self.assertNotIn(" 50%", r.text)

    def test_repeated_lines_collapse_with_count(self) -> None:
        text = "\n".join(["warming cache"] * 500 + ["WARN deprecated option --foo"] * 40 + [f"line {i}" for i in range(100)])
        r = co.compress(text)
        self.assertIn("warming cache [×500]", r.text)
        self.assertIn("WARN deprecated option --foo [×40]", r.text)

    def test_ansi_codes_are_stripped(self) -> None:
        text = "\x1b[31mERROR\x1b[0m: boom\n" + "\n".join(f"\x1b[32mok {i}\x1b[0m" for i in range(200))
        r = co.compress(text)
        self.assertIn("ERROR: boom", r.text)
        self.assertNotIn("\x1b", r.text)


class Guarantees(TempRepoCase):
    def test_short_output_passes_through_unchanged(self) -> None:
        text = "hello\nworld\nerror: tiny\n"
        self.assertEqual(co.compress(text).text, "hello\nworld\nerror: tiny")
        self.assertEqual(co.compress("").text, "")

    def test_deterministic_and_idempotent(self) -> None:
        for name in ("pytest_fail.txt", "npm_test.txt", "tsc_errors.txt", "stack_deps.txt"):
            once = co.compress(fixture(name)).text
            self.assertEqual(once, co.compress(fixture(name)).text, name)
            self.assertEqual(co.compress(once).text, once, f"{name}: compact output is a fixed point")

    def test_cap_exceeded_keeps_highest_priority_and_says_how_many_errors_were_dropped(self) -> None:
        text = "\n".join(f"src/m{i}.py:{i}:1: error: bad thing {i}" for i in range(300)) + "\nFinal: 300 errors\n"
        r = co.compress(text)
        self.assertTrue(within_cap(r.text))
        self.assertGreater(r.errors_omitted, 0)
        self.assertIn(f"… {r.errors_omitted} more error lines omitted (cap reached; see the full log)", r.text)
        self.assertIn("Final: 300 errors", r.text, "the last error line leads")
        self.assertIn("src/m0.py:0:1: error: bad thing 0", r.text)

    def test_property_no_error_line_lost_under_the_cap(self) -> None:
        rng = random.Random(1234)
        noise_pool = ["compiling", "linking", "resolving", "downloading", "  at helper", "info: ok", "PASS test", "    | code"]
        error_pool = ["error: {}", "FAILED test_{}", "Traceback marker {} exception", "panic: {}", "fatal: {}",
                      "src/f{}.ts(1,1): error TS1000: x", "E       assert {} == 0", "npm ERR! code {}", "x_{}.py:12:1: E501 too long"]
        for trial in range(120):
            n_err = rng.randint(1, 25)
            errors = [rng.choice(error_pool).format(f"{trial}_{k}") for k in range(n_err)]
            lines = [f"{rng.choice(noise_pool)} {rng.randint(0, 9999)}" for _ in range(rng.randint(50, 1500))]
            for e in errors:
                lines.insert(rng.randint(0, len(lines)), e)
            r = co.compress("\n".join(lines))
            self.assertTrue(within_cap(r.text), trial)
            self.assertEqual(r.errors_omitted, 0, trial)
            for e in errors:
                self.assertIn(e, r.text, f"trial {trial} lost {e!r}")


class Redaction(TempRepoCase):
    def test_secrets_are_masked(self) -> None:
        key = "sk-ant-" + "a" * 30
        text = (f"ANTHROPIC_API_KEY={key}\nAuthorization: Bearer abcdefghijklmnop1234\npassword: hunter2hunter2\n"
                "url postgres://admin:s3cretpw@db/x\nghp_" + "b" * 36 + "\nAKIAABCDEFGHIJKLMNOP\nkeep this line\n")
        out = co.redact(text)
        for secret in (key, "abcdefghijklmnop1234", "hunter2hunter2", "s3cretpw", "b" * 36, "AKIAABCDEFGHIJKLMNOP"):
            self.assertNotIn(secret, out)
        self.assertIn("Authorization: Bearer [REDACTED]", out)
        self.assertIn("postgres://admin:[REDACTED]@db/x", out)
        self.assertIn("keep this line", out)


class Runner(TempRepoCase):
    def run_cli(self, *cmd: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        e = {**os.environ, "CLAUDE_PROJECT_DIR": str(self.repo), **(env or {})}
        return subprocess.run([str(ROOT / "scripts/run_compact.sh"), *cmd], cwd=self.repo, capture_output=True, text=True, env=e, timeout=60)

    def logs(self) -> list[Path]:
        return sorted((self.repo / ".kilamu/state/logs").glob("run-*.log"))

    def test_saves_full_redacted_log_and_prints_compact_footer(self) -> None:
        secret = "ghp_" + "c" * 36
        p = self.run_cli(f"echo token {secret}; seq 1 400; echo 'error: broke'; exit 3")
        self.assertEqual(p.returncode, 3)
        self.assertIn("error: broke", p.stdout)
        self.assertNotIn(secret, p.stdout)
        self.assertRegex(p.stdout.strip().splitlines()[-1],
                         r"^\[kilamu-run\] exit 3 · \d+\.\d\ds · 402 lines → \d+ \(\d+ removed\) · full log: \.kilamu/state/logs/run-[\w-]+\.log$")
        [log] = self.logs()
        full = log.read_text()
        self.assertIn("\n400\n", full, "the full log keeps everything")
        self.assertNotIn(secret, full)
        self.assertEqual(oct(log.stat().st_mode & 0o777), "0o600")
        self.assertEqual((self.repo / ".kilamu/.gitignore").read_text(), "*\n", "the log directory is git ignored")

    def test_argv_form_and_short_output(self) -> None:
        p = self.run_cli("printf", "%s\\n", "a b", "c")
        self.assertEqual(p.returncode, 0)
        self.assertTrue(p.stdout.startswith("a b\nc\n[kilamu-run] exit 0"))

    def test_logs_are_rotated_to_the_latest_50(self) -> None:
        logs = co.kc.state_dir(self.repo, "logs")
        (logs / "hook-errors.log").write_text("keep\n")
        for i in range(55):
            p = logs / f"run-old-{i:02d}.log"
            p.write_text("x")
            os.utime(p, ns=(i * 10**9, i * 10**9))
        self.assertEqual(self.run_cli("true").returncode, 0)
        runs = self.logs()
        self.assertEqual(len(runs), co.KEEP_LOGS)
        self.assertNotIn(logs / "run-old-00.log", runs)
        self.assertTrue((logs / "hook-errors.log").exists(), "rotation never touches the hook error log")

    def test_timeout_is_reported(self) -> None:
        out = io.StringIO()
        with redirect_stdout(out):
            code = co.run(["sleep 5"], timeout=0.5, root=self.repo)
        self.assertEqual(code, 124)
        self.assertIn("timed out after 0.5s", out.getvalue())

    def test_flag_off_runs_the_command_untouched(self) -> None:
        self.set_features(compact_output=False)
        p = self.run_cli("seq 1 300; printf '\\033[31mred\\033[0m\\n'")
        self.assertEqual(p.stdout, "\n".join(str(i) for i in range(1, 301)) + "\n\x1b[31mred\x1b[0m\n")
        self.assertFalse((self.repo / ".kilamu/state/logs").exists())

    def test_stdin_cli(self) -> None:
        p = subprocess.run(["python3", str(ROOT / "scripts/compact_output.py")], input=fixture("tsc_errors.txt"),
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(p.returncode, 0)
        self.assertIn("error TS2322", p.stdout)
        self.assertLess(len(p.stdout.splitlines()), 30)
