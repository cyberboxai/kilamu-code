"""kilamu_common: flags (both states), data dir, trust rule, error log. No model, no network."""
from __future__ import annotations

import os

from tests.python.helpers import TempRepoCase

import kilamu_common as kc


class FlagTests(TempRepoCase):
    def test_all_flags_default_true_without_config(self) -> None:
        for f in kc.FLAGS:
            self.assertTrue(kc.flag_enabled(f, self.repo), f)

    def test_each_flag_switches_off_independently(self) -> None:
        for off in kc.FLAGS:
            self.set_features(**{off: False})
            for f in kc.FLAGS:
                self.assertEqual(kc.flag_enabled(f, self.repo), f != off, (off, f))

    def test_non_boolean_or_broken_config_keeps_default(self) -> None:
        self.set_features(repomap="no")  # type: ignore[arg-type]
        self.assertTrue(kc.flag_enabled("repomap", self.repo))
        (self.repo / ".kilamu" / "config.json").write_text("{not json", encoding="utf-8")
        self.assertTrue(kc.flag_enabled("triage", self.repo))

    def test_unknown_flag_is_an_error(self) -> None:
        with self.assertRaises(ValueError):
            kc.flag_enabled("nope", self.repo)

    def test_data_dir_env_override(self) -> None:
        os.environ["KILAMU_DATA_DIR"] = str(self.tmp / "elsewhere")
        self.assertEqual(kc.data_dir(self.repo), self.tmp / "elsewhere")


class TrustTests(TempRepoCase):
    def test_untrusted_until_registered(self) -> None:
        self.assertFalse(kc.is_trusted(self.repo))
        (self.repo / ".kilamu").mkdir()
        (self.repo / ".kilamu" / ".trust-token").write_text("cloned-token\n")
        self.assertFalse(kc.is_trusted(self.repo), "a token without a user-scope entry is not trusted")
        self.trust()
        self.assertTrue(kc.is_trusted(self.repo))

    def test_swapped_token_is_untrusted(self) -> None:
        self.trust()
        (self.repo / ".kilamu" / ".trust-token").write_text("other\n")
        self.assertFalse(kc.is_trusted(self.repo))


class StateAndLogTests(TempRepoCase):
    def test_state_dir_creates_gitignored_data_dir(self) -> None:
        p = kc.state_dir(self.repo, "logs")
        self.assertTrue(p.is_dir())
        self.assertEqual((self.repo / ".kilamu" / ".gitignore").read_text(), "*\n")

    def test_state_dir_refuses_symlink(self) -> None:
        (self.repo / ".kilamu").mkdir()
        target = self.tmp / "outside"
        target.mkdir()
        os.symlink(target, self.repo / ".kilamu" / "state")
        with self.assertRaises(OSError):
            kc.state_dir(self.repo, "logs")

    def test_log_hook_error_appends_and_never_raises(self) -> None:
        kc.log_hook_error(self.repo, "unit", RuntimeError("boom\nline2"))
        text = (self.repo / ".kilamu" / "state" / "logs" / "hook-errors.log").read_text()
        self.assertIn("unit: RuntimeError: boom line2", text)
        os.environ["KILAMU_DATA_DIR"] = "/proc/forbidden/dir"
        kc.log_hook_error(self.repo, "unit", "still fine")  # unwritable: swallowed

    def test_estimate_tokens(self) -> None:
        self.assertEqual(kc.estimate_tokens(""), 0)
        self.assertEqual(kc.estimate_tokens("abcde"), 2)
