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


class OptInFlagTests(TempRepoCase):
    """The adopted capabilities are off without config and turn on only with an explicit true."""

    def write_config(self, data: dict) -> None:
        import json
        d = self.repo / ".kilamu"
        d.mkdir(exist_ok=True)
        (d / "config.json").write_text(json.dumps({"version": 1, **data}), encoding="utf-8")

    def test_opt_in_flags_default_false(self) -> None:
        for f in kc.OPT_IN_FLAGS:
            self.assertFalse(kc.flag_enabled(f, self.repo), f)

    def test_opt_in_flag_needs_a_real_true(self) -> None:
        for value in ("true", 1, None, "yes"):
            self.set_features(preflight=value)  # type: ignore[arg-type]
            self.assertFalse(kc.flag_enabled("preflight", self.repo), value)
        self.set_features(preflight=True)
        self.assertTrue(kc.flag_enabled("preflight", self.repo))
        self.assertFalse(kc.flag_enabled("loop_lock", self.repo))

    def test_policies_default_and_ignore_wrong_types(self) -> None:
        self.assertEqual(kc.policy("hookProfile", self.repo), "full")
        self.write_config({"policies": {"hookProfile": "core", "evidenceMaxRuns": "9"}})
        self.assertEqual(kc.policy("hookProfile", self.repo), "core")
        self.assertEqual(kc.policy("evidenceMaxRuns", self.repo), 5)

    def test_hook_profiles(self) -> None:
        expected = {
            "none": set(),
            "minimal": {"guard"},
            "core": {"guard", "preflight", "session-start", "pre-compact", "task-completed", "session-end"},
            "full": set(kc.HOOK_IDS),
        }
        for profile, allowed in expected.items():
            self.write_config({"policies": {"hookProfile": profile}})
            got = {h for h in kc.HOOK_IDS if kc.hook_allowed(h, self.repo)}
            self.assertEqual(got, allowed, profile)

    def test_unknown_profile_keeps_previous_behaviour(self) -> None:
        self.write_config({"policies": {"hookProfile": "strict"}})
        self.assertTrue(all(kc.hook_allowed(h, self.repo) for h in kc.HOOK_IDS))
        with self.assertRaises(ValueError):
            kc.hook_allowed("nope", self.repo)
