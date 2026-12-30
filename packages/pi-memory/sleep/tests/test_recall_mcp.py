"""sleepkit.recall_mcp: read-only MCP recall for other agents (@geraldi/pi-memory)."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)
from sleepkit import recall_mcp as R  # noqa: E402

T2 = {"tier": "t2", "ref": "preference-amber", "text": "#preference Use amber for the console."}
T1 = {"tier": "t1", "ref": "c1", "text": "Console theme may change next week."}


class RecallTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.memory = self.root / "memory"
        self.memory.mkdir()
        self.long = self.memory / "MEMORY.md"
        self.long.write_text("# Memory\n\n- #preference Use amber for the console. [S1] [S2]\n", encoding="utf-8")

    def ask(self, query="console", sleep=()):
        return R.recall(query, self.root, lambda _: [], lambda _: list(sleep))

    def test_sleep_records_replace_migrated_lines(self):
        self.assertEqual([h["source"] for h in self.ask()], ["MEMORY.md:3"])
        self.assertEqual([(h["tier"], h["source"]) for h in self.ask(sleep=[T2, T1])],
                         [("durable", "sleep:preference-amber"), ("provisional", "sleep:c1")])

    def test_works_without_old_files(self):
        self.long.unlink()
        self.assertEqual(self.ask(), [])
        self.assertEqual(len(self.ask(sleep=[T2])), 1)

    def test_observations_expire(self):
        now = datetime.now(timezone.utc)
        (self.memory / ".dream").mkdir()
        (self.memory / ".dream/observations.json").write_text(json.dumps({"notes": [
            {"time": (now - timedelta(days=d)).isoformat(), "sources": ["s:%d" % d], "text": "Console note %d" % d}
            for d in (1, 15)]}), encoding="utf-8")
        self.assertEqual([h["text"] for h in self.ask() if h["tier"] == "provisional"], ["Console note 1"])

    def test_private_data_is_refused_and_hidden(self):
        with self.assertRaises(ValueError):
            self.ask("password: hunter2")
        self.long.write_text("#lesson console password: hunter2\n", encoding="utf-8")
        self.assertEqual(self.ask(), [])

    def test_read_only(self):
        self.assertEqual([t["name"] for t in R.dispatch({"method": "tools/list"})["tools"]], ["recall"])
        with self.assertRaises(LookupError):
            R.dispatch({"method": "tools/call", "params": {"name": "write"}})

    def test_stdio_server_from_another_directory(self):
        env = dict(os.environ, HOME=str(self.root), USERPROFILE=str(self.root), SLEEP_HOME=str(self.root / "sleep"))
        env.pop("PYTHONPATH", None)
        env.pop("SLEEP_MEMORY_DIR", None)
        subprocess.run([sys.executable, "-c", "from sleepkit import store; print(store.add_candidate("
                        "'Deploys need the VPN \u2192 caf\u00e9.', source='user', cwd='/w'))"],
                       cwd=REPO, env=dict(env, PYTHONIOENCODING="utf-8"), check=True, capture_output=True)
        requests = [{"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
                    {"method": "notifications/initialized"},
                    {"id": 2, "method": "tools/call", "params": {"name": "recall", "arguments": {"query": "vpn"}}},
                    {"id": 3, "method": "nope"}]
        out = subprocess.run([sys.executable, "-B", os.path.join(REPO, "recall-mcp.py")], cwd=self.root, env=env,
                             input="".join(json.dumps(r) + "\n" for r in requests), capture_output=True,
                             text=True, encoding="utf-8", check=True)
        got = [json.loads(line) for line in out.stdout.splitlines()]
        self.assertEqual([r["id"] for r in got], [1, 2, 3])
        self.assertEqual(json.loads(got[1]["result"]["content"][0]["text"])[0]["text"],
                         "Deploys need the VPN \u2192 caf\u00e9.")
        self.assertEqual(got[2]["error"]["code"], -32601)


if __name__ == "__main__":
    unittest.main()
