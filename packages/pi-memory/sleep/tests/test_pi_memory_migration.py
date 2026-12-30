"""Migration from npm pi-memory and the T2 context block (@geraldi/pi-memory)."""
import importlib
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

MEMORY = """<!-- 2026-11-02 20:10:14 [01a19c5d] -->
# Seeded context from Pi transcripts

Intro line.

## Tooling preferences

- #preference #npm Use `mise` for global npm installs. [S1]
- #lesson #ci Lint chain is tsc then oxlint. [S2]

## Transcript sources

[S1] /sessions/a.jsonl:L16
[S2] /sessions/b.jsonl:L4

<!-- 2026-12-30 23:58:51 [01a2c7bc] -->
#decision #pi Load own Pi packages from npm, not local links.

<!-- 2026-12-30 23:59:00 [01a2c7bc] -->
#preference #parallelism When the user asks for subagent-driven work, the main agent only coordinates.
"""

SCRATCH = """# Scratchpad

<!-- 2026-12-24 09:41:55 [01a2a5d8] -->
- [ ] WIKA SEO 12 - verify inquiry tracking
<!-- 2026-12-24 09:42:55 [01a2a5d8] -->
- [x] Done item
<!-- 2026-11-05 17:00:44 [01a1ab1e] -->
- [ ] Reconnect Space authentication
"""


class MigrationTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.src = tempfile.mkdtemp()
        with open(os.path.join(self.src, "MEMORY.md"), "w") as fh:
            fh.write(MEMORY)
        with open(os.path.join(self.src, "SCRATCHPAD.md"), "w") as fh:
            fh.write(SCRATCH)
        self.old_env = dict(os.environ)
        os.environ["SLEEP_HOME"] = self.home
        os.environ.pop("SLEEP_MEMORY_DIR", None)
        from sleepkit import paths, store, migrate_pi_memory, t2context
        for mod in (paths, store, migrate_pi_memory, t2context):
            importlib.reload(mod)
        self.m, self.t2, self.paths = migrate_pi_memory, t2context, paths

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.old_env)

    def run_migration(self):
        return self.m.migrate(self.src, self.src, [("WIKA", "/work/wika")])

    def test_parse_splits_seed_bullets_and_resolves_sources(self):
        entries = self.m.parse_memory(MEMORY)
        self.assertEqual(len(entries), 4)
        self.assertEqual(entries[0]["text"], "#preference #npm Use `mise` for global npm installs.")
        self.assertEqual(entries[0]["evidence"], ["/sessions/a.jsonl:L16"])
        self.assertEqual(entries[2]["date"], "2026-12-30")

    def test_migrates_to_t2_and_t1_once(self):
        rep = self.run_migration()
        self.assertEqual((len(rep["t2"]), len(rep["t1"]), rep["skipped"]), (4, 2, []))
        again = self.run_migration()
        self.assertEqual((len(again["t2"]), len(again["t1"])), (0, 0))
        self.assertEqual(len(again["skipped"]), 6)

        block = self.t2.render()
        self.assertEqual(block["total"], 4)
        self.assertIn("Load own Pi packages from npm", block["text"])
        # Newest first.
        self.assertLess(block["text"].index("2026-12-30"), block["text"].index("2026-11-02"))

        from sleepkit import store
        t1 = store.list_candidates(status="provisional", with_body=True)
        cwd = {c["_body"]: c["cwd"] for c in t1}
        self.assertEqual(cwd["Open item: WIKA SEO 12 - verify inquiry tracking"], "/work/wika")
        self.assertEqual(cwd["Open item: Reconnect Space authentication"], self.src)

    def test_relay_heuristic_is_overridden_and_marked(self):
        self.run_migration()
        mdir = self.paths.memory_dir()
        texts = [open(os.path.join(mdir, n)).read() for n in os.listdir(mdir) if n != "MEMORY.md"]
        subagent = [t for t in texts if "subagent-driven" in t][0]
        self.assertIn("source: user", subagent)
        self.assertIn("relay_override:", subagent)
        lesson = [t for t in texts if "oxlint" in t][0]
        self.assertIn("kind: warning", lesson)

    def test_render_caps_output_and_reports_hidden_records(self):
        self.run_migration()
        block = self.t2.render(max_chars=170)
        self.assertEqual(block["shown"], 1)
        self.assertIn("3 other records are not shown", block["text"])
        # A preference is kept before a newer fact.
        self.assertIn("preference", block["text"])

    def test_cli_prints_json(self):
        import subprocess
        repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        out = subprocess.run([sys.executable, "-m", "sleepkit.t2context"], cwd=repo, capture_output=True,
                             text=True, env=dict(os.environ, PYTHONPATH=repo), check=True).stdout
        self.assertEqual(json.loads(out)["text"], "")


if __name__ == "__main__":
    unittest.main()
