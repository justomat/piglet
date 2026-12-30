"""Once-per-slot scheduling for the @geraldi/pi-memory daily dream pass."""
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sleepkit import pinightly  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class SlotTest(unittest.TestCase):
    def test_slot_before_and_after_the_time(self):
        at = pinightly.parse_at("03:00")
        self.assertEqual(pinightly.slot_key(pinightly.current_slot(dt.datetime(2026, 12, 31, 2, 59), at)),
                         "2026-12-30T03:00")
        self.assertEqual(pinightly.slot_key(pinightly.current_slot(dt.datetime(2026, 12, 31, 3, 0), at)),
                         "2026-12-31T03:00")
        with self.assertRaises(ValueError):
            pinightly.parse_at("25:00")

    def test_claim_runs_once_per_slot(self):
        home = tempfile.mkdtemp()
        self.assertEqual(pinightly.claim(home, "2026-12-30T03:00", catch_up=True), "initialized")
        self.assertEqual(pinightly.claim(home, "2026-12-30T03:00", catch_up=True), "done")
        self.assertEqual(pinightly.claim(home, "2026-12-31T03:00", catch_up=True), "run")
        self.assertEqual(pinightly.claim(home, "2026-12-31T03:00", catch_up=False), "done")
        open(os.path.join(home, pinightly.LOCK), "w").close()
        self.assertEqual(pinightly.claim(home, "2027-01-01T03:00", catch_up=False), "busy")

    def test_scheduled_run_without_state_runs(self):
        home = tempfile.mkdtemp()
        self.assertEqual(pinightly.claim(home, "2026-12-31T03:00", catch_up=False), "run")


class RunnerTest(unittest.TestCase):
    def test_runner_applies_config_env_and_logs(self):
        home = tempfile.mkdtemp()
        cfg = os.path.join(home, "cfg.json")
        with open(cfg, "w") as fh:
            json.dump({"at": "03:00", "env": {"SLEEP_HOME": home}}, fh)
        env = {"PATH": os.environ.get("PATH", ""), "HOME": tempfile.mkdtemp()}
        if os.name == "nt":
            env["SYSTEMROOT"] = os.environ.get("SYSTEMROOT", "")
        cmd = [sys.executable, os.path.join(REPO, "pi-nightly.py"), "--config", cfg, "--catch-up"]
        out = subprocess.run(cmd, cwd=tempfile.gettempdir(), env=env, capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(out.stdout)["verdict"], "initialized")
        subprocess.run(cmd + ["--log"], cwd=tempfile.gettempdir(), env=env, capture_output=True, check=True)
        with open(os.path.join(home, "logs", "nightly.log")) as fh:
            self.assertIn('"verdict": "done"', fh.read())


if __name__ == "__main__":
    unittest.main()
