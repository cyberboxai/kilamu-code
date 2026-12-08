"""Loop lock (adopted principle 4): exactly one acquirer wins, stale locks are detected by pid and time."""
from __future__ import annotations

import io
import json
import multiprocessing as mp
import os
import socket
import subprocess
import sys
import time
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from tests.python.helpers import TempRepoCase

import loop_lock as ll


def _race(root: str, barrier, results, idx: int) -> None:
    barrier.wait()
    ok, _ = ll.acquire(Path(root), f"loop-{idx}", ttl=60)
    results[idx] = 1 if ok else 0


def dead_pid() -> int:
    p = subprocess.Popen([sys.executable, "-c", "pass"])
    p.wait()
    return p.pid


class LockTests(TempRepoCase):
    def setUp(self) -> None:
        super().setUp()
        self.set_features(loop_lock=True)

    def plant(self, **info) -> Path:
        path = ll.lock_path(self.repo)
        now = time.time()
        base = {"owner": "old", "host": socket.gethostname(), "pid": None, "token": "t-old", "acquiredAt": now,
                "heartbeat": now, "ttl": 60.0}
        base.update(info)
        path.write_text(json.dumps(base))
        return path

    def race(self, n: int = 8) -> int:
        ctx = mp.get_context("fork") if sys.platform != "win32" else mp.get_context("spawn")
        barrier = ctx.Barrier(n)
        results = ctx.Array("i", n)
        procs = [ctx.Process(target=_race, args=(str(self.repo), barrier, results, i)) for i in range(n)]
        for p in procs:
            p.start()
        for p in procs:
            p.join(30)
        return sum(results)

    def test_second_acquirer_is_refused(self) -> None:
        ok, a = ll.acquire(self.repo, "orchestrate")
        self.assertTrue(ok)
        ok, held = ll.acquire(self.repo, "another-loop")
        self.assertFalse(ok)
        self.assertEqual(held["owner"], "orchestrate")

    def test_concurrent_acquirers_exactly_one_wins(self) -> None:
        for _ in range(3):
            self.assertEqual(self.race(), 1)
            ll.release(self.repo, None, force=True)

    def test_concurrent_breakers_of_a_stale_lock_exactly_one_wins(self) -> None:
        for _ in range(3):
            self.plant(heartbeat=time.time() - 3600)
            self.assertEqual(self.race(), 1)
            ll.release(self.repo, None, force=True)

    def test_creation_is_exclusive_even_if_an_existence_check_lies(self) -> None:
        """A lock that appears between a check and a create (the race) must still win: simulated by making
        every existence check say 'no lock'. Only exclusive creation refuses then."""
        from unittest import mock
        self.plant(token="t-live")
        with mock.patch.object(Path, "exists", return_value=False):
            ok, _ = ll.acquire(self.repo, "racer")
        self.assertFalse(ok)
        self.assertEqual(json.loads(ll.lock_path(self.repo).read_text())["token"], "t-live")

    def test_a_breaker_in_progress_blocks_a_second_breaker(self) -> None:
        path = self.plant(heartbeat=time.time() - 3600)
        breaker = path.with_name(path.name + ".break")
        breaker.write_text("")  # another process is breaking this lock right now
        self.assertFalse(ll.acquire(self.repo, "second")[0])
        self.assertTrue(path.exists(), "only the process holding the breaker may remove the stale lock")
        old = time.time() - 120
        os.utime(breaker, (old, old))  # that process crashed: its breaker expires
        self.assertTrue(ll.acquire(self.repo, "second")[0])

    def test_stale_by_dead_pid(self) -> None:
        self.plant(pid=dead_pid())
        ok, info = ll.acquire(self.repo, "new")
        self.assertTrue(ok)
        self.assertEqual(info["owner"], "new")

    def test_live_pid_on_this_host_holds(self) -> None:
        self.plant(pid=os.getpid())
        self.assertFalse(ll.acquire(self.repo, "new")[0])

    def test_pid_on_another_host_is_judged_by_time_only(self) -> None:
        self.plant(pid=dead_pid(), host="other-host")
        self.assertFalse(ll.acquire(self.repo, "new")[0])
        self.plant(pid=dead_pid(), host="other-host", heartbeat=time.time() - 120)
        self.assertTrue(ll.acquire(self.repo, "new")[0])

    def test_stale_by_time_and_heartbeat_keeps_it_fresh(self) -> None:
        ok, info = ll.acquire(self.repo, "loop", ttl=1)
        time.sleep(1.2)
        self.assertTrue(ll.heartbeat(self.repo, info["token"]))
        self.assertFalse(ll.acquire(self.repo, "other")[0], "a heartbeat keeps the lock")
        time.sleep(1.2)
        self.assertTrue(ll.acquire(self.repo, "other")[0], "no heartbeat past the ttl: stale")

    def test_a_lock_being_written_is_held_and_an_old_empty_one_is_stale(self) -> None:
        path = ll.lock_path(self.repo)
        path.write_text("")
        self.assertFalse(ll.acquire(self.repo, "x")[0])
        old = time.time() - 60
        os.utime(path, (old, old))
        self.assertTrue(ll.acquire(self.repo, "x")[0])

    def test_release_needs_the_token(self) -> None:
        ok, info = ll.acquire(self.repo, "loop")
        self.assertFalse(ll.release(self.repo, "wrong"))
        self.assertFalse(ll.heartbeat(self.repo, "wrong"))
        self.assertTrue(ll.lock_path(self.repo).exists())
        self.assertTrue(ll.release(self.repo, info["token"]))
        self.assertTrue(ll.acquire(self.repo, "next")[0])

    def test_status_hides_the_token(self) -> None:
        ll.acquire(self.repo, "loop")
        st = ll.status(self.repo)
        self.assertTrue(st["held"])
        self.assertNotIn("token", st)


class CliTests(TempRepoCase):
    def test_off_by_default(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        with redirect_stderr(io.StringIO()):
            self.assertEqual(ll.main(["acquire", "--owner", "x"]), 3)
        self.assertFalse((self.repo / ".kilamu").exists())

    def test_two_cli_acquirers(self) -> None:
        os.environ["CLAUDE_PROJECT_DIR"] = str(self.repo)
        self.set_features(loop_lock=True)
        with redirect_stdout(io.StringIO()) as out:
            self.assertEqual(ll.main(["acquire", "--owner", "a"]), 0)
        token = out.getvalue().strip()
        with redirect_stderr(io.StringIO()) as err:
            self.assertEqual(ll.main(["acquire", "--owner", "b"]), 1)
        self.assertIn("held by a", err.getvalue())
        with redirect_stdout(io.StringIO()):
            self.assertEqual(ll.main(["release", "--token", token]), 0)
            self.assertEqual(ll.main(["acquire", "--owner", "b"]), 0)
        with redirect_stderr(io.StringIO()):
            self.assertEqual(ll.main(["acquire", "--owner", "c", "--ttl", "0"]), 2)
