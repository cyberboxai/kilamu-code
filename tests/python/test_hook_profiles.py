"""Hook profiles (adopted principle 8): none, minimal, core, full; the three implementations agree."""
from __future__ import annotations

import json
import os
import subprocess

from tests.python.helpers import ROOT, TempRepoCase

import kilamu_common as kc

EXPECTED = {
    "none": set(),
    "minimal": {"guard"},
    "core": {"guard", "preflight", "session-start", "pre-compact", "task-completed", "session-end"},
    "full": set(kc.HOOK_IDS),
}
DANGEROUS = {"tool_name": "Bash", "tool_input": {"command": "rm -rf /"}, "session_id": "s1"}


class ProfileTests(TempRepoCase):
    def set_profile(self, profile: str | None, one_line: bool = False) -> None:
        d = self.repo / ".kilamu"
        d.mkdir(exist_ok=True)
        cfg: dict = {"version": 1}
        if profile is not None:
            cfg["policies"] = {"hookProfile": profile}
        (d / "config.json").write_text(json.dumps(cfg) if one_line else json.dumps(cfg, indent=2), encoding="utf-8")

    def env(self) -> dict[str, str]:
        return {**os.environ, "CLAUDE_PROJECT_DIR": str(self.repo), "CLAUDE_PLUGIN_ROOT": str(ROOT)}

    def shell_allowed(self) -> set[str]:
        script = f'. "{ROOT}/hooks/profile.sh"; for h in {" ".join(kc.HOOK_IDS)}; do kilamu_hook_allowed $h && echo $h; done; true'
        out = subprocess.run(["sh", "-c", script], capture_output=True, text=True, env=self.env(), check=True)
        return set(out.stdout.split())

    def ts_allowed(self) -> set[str]:
        code = (f"import {{ hookProfileAllows }} from {json.dumps(str(ROOT / 'src/cli/hook-gate.ts'))};"
                f"for (const h of {json.dumps(list(kc.HOOK_IDS))}) if (hookProfileAllows({json.dumps(str(self.repo / '.kilamu'))}, h)) console.log(h);")
        out = subprocess.run(["node", "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", code],
                             capture_output=True, text=True, env=self.env(), check=True)
        return set(out.stdout.split())

    def py_allowed(self) -> set[str]:
        return {h for h in kc.HOOK_IDS if kc.hook_allowed(h, self.repo)}

    def test_shell_ts_and_python_tables_match_the_spec(self) -> None:
        for profile, expected in EXPECTED.items():
            for one_line in (False, True):
                self.set_profile(profile, one_line)
                self.assertEqual(self.shell_allowed(), expected, ("shell", profile, one_line))
                self.assertEqual(self.ts_allowed(), expected, ("ts", profile, one_line))
                self.assertEqual(self.py_allowed(), expected, ("python", profile, one_line))

    def test_missing_or_unknown_profile_keeps_every_hook(self) -> None:
        for profile in (None, "strict", "constructor", "__proto__"):
            self.set_profile(profile)
            for impl in (self.shell_allowed, self.ts_allowed, self.py_allowed):
                self.assertEqual(impl(), set(kc.HOOK_IDS), (impl.__name__, profile))

    def guard(self) -> str:
        out = subprocess.run(["sh", str(ROOT / "hooks/guard.sh")], input=json.dumps(DANGEROUS), capture_output=True,
                             text=True, env=self.env(), check=True)
        return out.stdout

    def test_guard_follows_the_profile_end_to_end(self) -> None:
        self.trust()
        for profile, blocks in (("full", True), ("core", True), ("minimal", True), ("none", False)):
            self.set_profile(profile)
            self.assertEqual('"deny"' in self.guard(), blocks, profile)
        self.set_profile(None)
        self.assertIn('"deny"', self.guard(), "default behaviour is unchanged")

    def test_lifecycle_hook_follows_the_profile(self) -> None:
        self.trust()
        payload = json.dumps({"session_id": "s1", "source": "startup", "cwd": str(self.repo)})
        prelude = (f"import {{ hookPrelude }} from {json.dumps(str(ROOT / 'src/cli/hook-gate.ts'))};"
                   f"console.log(JSON.stringify(hookPrelude('session-start', {payload})));")
        results = {}
        for profile in ("full", "minimal"):
            self.set_profile(profile)
            out = subprocess.run(["node", "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", prelude],
                                 capture_output=True, text=True, env={**self.env(), "CLAUDE_PLUGIN_ROOT": ""}, check=True)
            results[profile] = out.stdout.strip()
        self.assertEqual(results["full"], "null", "full: the handler runs")
        self.assertEqual(results["minimal"], '{"exitCode":0}', "minimal: session-start is skipped")

    def test_the_guard_asks_before_the_profile_changes(self) -> None:
        self.trust()
        self.set_profile(None)
        for cmd in ("kilamu config set policies.hookProfile none", "bin/kilamu config set policies '{\"hookProfile\":\"none\"}'"):
            payload = {**DANGEROUS, "tool_input": {"command": cmd}}
            out = subprocess.run(["sh", str(ROOT / "hooks/guard.sh")], input=json.dumps(payload), capture_output=True,
                                 text=True, env=self.env(), check=True).stdout
            self.assertIn("hook-profile-change", out, cmd)
        payload = {**DANGEROUS, "tool_input": {"command": "kilamu config get policies.hookProfile"}}
        out = subprocess.run(["sh", str(ROOT / "hooks/guard.sh")], input=json.dumps(payload), capture_output=True,
                             text=True, env=self.env(), check=True).stdout
        self.assertNotIn("hook-profile-change", out)
