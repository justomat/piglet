"""The `pi` transport and the SLEEP_HOST_TRANSPORT default (@geraldi/pi-memory)."""
import os
import stat
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sleepkit import llm  # noqa: E402

FAKE_PI = """#!/bin/sh
# Echo argv on stderr and the prompt on stdout, so the test can read both.
echo "$@" 1>&2
cat
"""


class PiTransportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.pi = os.path.join(self.tmp, "pi")
        with open(self.pi, "w") as fh:
            fh.write(FAKE_PI)
        os.chmod(self.pi, os.stat(self.pi).st_mode | stat.S_IEXEC)
        self.system = os.path.join(self.tmp, "system.md")
        with open(self.system, "w") as fh:
            fh.write("You consolidate memory.")
        env = {k: v for k, v in os.environ.items()
               if k not in ("SLEEP_LLM_TRANSPORT", "SLEEP_HOST_TRANSPORT", "CLAUDE_BIN", "SLEEP_MODEL")}
        env.update({"SLEEP_HOME": self.tmp, "PI_BIN": self.pi})
        self.env = mock.patch.dict(os.environ, env, clear=True)
        self.env.start()

    def tearDown(self):
        self.env.stop()

    def test_host_default_is_used_when_nothing_is_forced(self):
        os.environ["SLEEP_HOST_TRANSPORT"] = "pi"
        self.assertEqual(llm.resolve_transport(), "pi")

    def test_operator_choice_beats_host_default(self):
        os.environ["SLEEP_HOST_TRANSPORT"] = "pi"
        os.environ["SLEEP_LLM_TRANSPORT"] = "http"
        self.assertEqual(llm.resolve_transport(), "http")
        del os.environ["SLEEP_LLM_TRANSPORT"]
        env_file = os.path.join(self.tmp, "env")
        with open(env_file, "w") as fh:
            fh.write("SLEEP_LLM_TRANSPORT=claude\n")
        with mock.patch.object(llm.paths, "env_file", return_value=env_file):
            self.assertEqual(llm.resolve_transport(), "claude")

    def test_run_passes_prompt_on_stdin_and_isolates_nested_pi(self):
        os.environ["SLEEP_LLM_TRANSPORT"] = "pi"
        res = llm.run(self.system, "remember this", add_dirs=[], allowed_tools="Read",
                      model="prov/model-x")
        self.assertEqual(res["exit"], 0)
        self.assertEqual(res["stdout"], "remember this")
        for flag in ("-p", "--no-session", "--no-extensions", "--no-context-files",
                     "--tools read,grep,find,ls", "--model prov/model-x", "--system-prompt " + self.system):
            self.assertIn(flag, res["stderr"])

    def test_write_calls_keep_default_tools(self):
        os.environ["SLEEP_LLM_TRANSPORT"] = "pi"
        res = llm.run(self.system, "x", add_dirs=[], allowed_tools=llm.WRITE_TOOLS)
        self.assertNotIn("--tools", res["stderr"])

    def test_empty_answer_is_a_failure(self):
        os.environ["SLEEP_LLM_TRANSPORT"] = "pi"
        res = llm.run(self.system, "", add_dirs=[])
        self.assertNotEqual(res["exit"], 0)

    def test_missing_binary_fails_loudly(self):
        os.environ["SLEEP_LLM_TRANSPORT"] = "pi"
        os.environ["PI_BIN"] = os.path.join(self.tmp, "nope")
        with mock.patch.object(llm.shutil, "which", return_value=None), \
                mock.patch.object(llm.os.path, "expanduser", return_value=os.path.join(self.tmp, "nope")):
            res = llm.run(self.system, "x", add_dirs=[])
        self.assertEqual(res["exit"], 127)


if __name__ == "__main__":
    unittest.main()
