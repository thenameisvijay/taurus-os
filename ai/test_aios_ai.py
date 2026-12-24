"""Run with: python3 -m unittest discover -s ai"""
import hashlib
import importlib.machinery
import importlib.util
import io
import json
import os
import pathlib
import tempfile
import threading
import unittest
import urllib.error
from unittest import mock

TMP = tempfile.TemporaryDirectory()
os.environ.update(AIOS_AI_STATE=TMP.name, AIOS_AI_RUN=TMP.name, AIOS_AI_CATALOGS=TMP.name + "/c.json")
loader = importlib.machinery.SourceFileLoader("aios_ai", str(pathlib.Path(__file__).with_name("aios-ai")))
ai = importlib.util.module_from_spec(importlib.util.spec_from_loader("aios_ai", loader))
loader.exec_module(ai)

DATA = bytes(range(256)) * 8192   # 2 MB


class FakeResponse(io.BytesIO):
    def __init__(self, data, status, length):
        super().__init__(data)
        self.status, self.headers = status, {"Content-Length": str(length)}


class Messages(unittest.TestCase):
    def test_refuses_system_role_and_empty_or_odd_input(self):
        for bad in ([], {}, {"messages": []}, {"messages": [{"role": "system", "content": "x"}]},
                    {"messages": [{"role": "user", "content": " "}]},
                    {"messages": [{"role": "user", "content": "a"}, {"role": "assistant", "content": "b"}]}):
            with self.assertRaises(ai.Problem):
                ai.check_messages(bad)

    def test_drops_oldest_turns_and_still_starts_with_the_user(self):
        turns = [{"role": r, "content": f"{i} " + "x" * 900} for i in range(20) for r in ("user", "assistant")]
        kept = ai.check_messages({"messages": turns + [{"role": "user", "content": "last"}]})
        self.assertEqual((kept[0]["role"], kept[-1]["content"]), ("user", "last"))
        self.assertLess(len(kept), 41)

    def test_refuses_a_message_that_cannot_fit(self):
        with self.assertRaises(ai.Problem) as e:
            ai.check_messages({"messages": [{"role": "user", "content": "x" * 100_000}]})
        self.assertEqual(e.exception.code, "too_long")


class Downloads(unittest.TestCase):
    def setUp(self):
        self.entry = {"id": "m", "name": "M", "url": "https://x.test/m", "sha256": hashlib.sha256(DATA).hexdigest()}
        pathlib.Path(os.environ["AIOS_AI_CATALOGS"]).write_text(json.dumps({"models": [
            self.entry, {"id": "../x", "name": "", "url": "https://x", "sha256": "0" * 64},
            {**self.entry, "id": "plain", "url": "http://x.test"}]}))
        self.models = ai.Models()
        self.models.delete("m")
        self.job = {"received": 0, "total": None, "cancel": threading.Event(), "phase": ""}

    def fetch(self, *responses):
        opener = mock.Mock()
        opener.open.side_effect = responses
        space = mock.Mock(free=10 ** 12)
        with mock.patch("urllib.request.build_opener", return_value=opener), \
                mock.patch("shutil.disk_usage", return_value=space), mock.patch("time.sleep"):
            self.models._run("m", self.job)
        return opener

    def test_catalog_skips_unsafe_entries(self):
        self.assertEqual(list(self.models.catalog), ["m"])

    def test_resumes_after_a_dropped_connection(self):
        with mock.patch.object(self.job["cancel"], "wait", return_value=False):
            opener = self.fetch(FakeResponse(DATA[:1_100_000], 200, len(DATA)),
                                FakeResponse(DATA[1_100_000:], 206, len(DATA) - 1_100_000))
        self.assertEqual(opener.open.call_args.args[0].get_header("Range"), "bytes=1100000-")
        self.assertEqual(self.models.path("m").read_bytes(), DATA)

    def test_restarts_if_the_server_ignores_resume(self):
        self.models.part("m").write_bytes(b"stale")
        self.fetch(FakeResponse(DATA, 200, len(DATA)))
        self.assertTrue(self.models.installed("m"))

    def test_damaged_file_is_removed(self):
        self.fetch(FakeResponse(b"wrong" * 10, 200, 50))
        self.assertFalse(self.models.installed("m") or self.models.part("m").exists())
        self.assertIn("damaged", self.models.errors["m"])

    def test_missing_file_is_not_retried(self):
        opener = self.fetch(urllib.error.HTTPError("u", 404, "no", {}, None))
        self.assertEqual(opener.open.call_count, 1)
        self.assertIn("m", self.models.errors)

    def test_refuses_when_memory_is_short(self):
        self.fetch(FakeResponse(DATA, 200, len(DATA)))
        with mock.patch.object(ai, "available_memory", return_value=10 ** 8), self.assertRaises(ai.Problem) as e:
            ai.Engine(self.models).start("m")
        self.assertEqual(e.exception.code, "not_enough_memory")


if __name__ == "__main__":
    unittest.main()
