"""sleepkit.search: ranked, read-only search over T2 and T1 (@geraldi/pi-memory)."""
import importlib
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class SearchTest(unittest.TestCase):
    def setUp(self):
        self.old_env = dict(os.environ)
        os.environ["SLEEP_HOME"] = tempfile.mkdtemp()
        os.environ.pop("SLEEP_MEMORY_DIR", None)
        from sleepkit import paths, store, search
        for mod in (paths, store, search):
            importlib.reload(mod)
        self.store, self.search = store, search
        self.home = os.path.expanduser("~")
        # Approved: add as user, then promote.
        ok, cid = store.add_candidate("Use mise for global npm installs.", kind="preference", source="user",
                                      cwd=self.home, tags=["preference", "npm"])
        self.assertTrue(ok, cid)
        self.assertTrue(store.promote(cid)[0])
        self.t2_id = cid
        store.add_candidate("The Verdaccio registry runs on port 4873 for npm.", kind="fact", source="user",
                            cwd=self.home, tags=["npm", "verdaccio"])
        store.add_candidate("Open item: verify WIKA GA4 dashboard.", kind="warning", source="user",
                            cwd="/work/wika", tags=["todo"])
        ok, refused = store.add_candidate("Use yarn for wika installs.", kind="fact", source="user",
                                          cwd="/work/wika")
        store.set_status(refused, "refused")

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.old_env)

    def test_ranks_and_prefers_approved_memory(self):
        hits = self.search.search("npm installs")
        self.assertEqual(hits[0]["id"], self.t2_id)
        self.assertEqual(hits[0]["tier"], "t2")
        self.assertEqual({h["tier"] for h in hits}, {"t2", "t1"})

    def test_promoted_record_is_listed_once(self):
        hits = self.search.search("mise", archive=True)
        self.assertEqual([h["tier"] for h in hits], ["t2"])

    def test_tier_tag_and_project_filters(self):
        self.assertTrue(all(h["tier"] == "t1" for h in self.search.search("npm", tier="t1")))
        todo = self.search.search("", tag="#todo")
        self.assertEqual([h["text"] for h in todo], ["Open item: verify WIKA GA4 dashboard."])
        wika = self.search.search("", project="/work/wika")
        self.assertEqual([h["kind"] for h in wika], ["warning"])
        # A home-wide record applies inside any project under home.
        under_home = self.search.search("mise", project=os.path.join(self.home, "src", "x"))
        self.assertEqual(len(under_home), 1)

    def test_refused_only_with_archive_flag(self):
        self.assertEqual(self.search.search("yarn"), [])
        self.assertEqual(self.search.search("yarn", archive=True)[0]["status"], "refused")

    def test_search_is_read_only(self):
        before = {n: os.path.getmtime(os.path.join(d, n))
                  for d in (self.search.paths.candidates_dir(), self.search.paths.memory_dir())
                  for n in os.listdir(d)}
        self.search.search("npm verdaccio wika")
        after = {n: os.path.getmtime(os.path.join(d, n))
                 for d in (self.search.paths.candidates_dir(), self.search.paths.memory_dir())
                 for n in os.listdir(d)}
        self.assertEqual(before, after)

    def test_cli_json(self):
        out = subprocess.run([sys.executable, "-m", "sleepkit.search", "--json", "--", "verdaccio"], cwd=REPO,
                             env=dict(os.environ, PYTHONPATH=REPO), capture_output=True, text=True, check=True)
        self.assertIn("4873", json.loads(out.stdout)[0]["text"])


if __name__ == "__main__":
    unittest.main()
