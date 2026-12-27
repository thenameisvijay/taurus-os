"""Run with: python3 -m unittest discover -s ai"""
import hashlib
import importlib.machinery
import importlib.util
import io
import json
import os
import pathlib
import socket
import tempfile
import threading
import time
import unittest
import urllib.error
from unittest import mock

TMP = tempfile.TemporaryDirectory()
os.environ.update(TAURUS_AI_STATE=TMP.name, TAURUS_AI_RUN=TMP.name, TAURUS_AI_CATALOGS=TMP.name + "/c.json")
loader = importlib.machinery.SourceFileLoader("taurus_ai", str(pathlib.Path(__file__).with_name("taurus-ai")))
ai = importlib.util.module_from_spec(importlib.util.spec_from_loader("taurus_ai", loader))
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


    def test_results_must_follow_their_action(self):
        ask = {"role": "user", "content": "how hot?"}
        call = {"role": "assistant", "content": "", "action": {"name": "system.status", "args": {}}}
        result = {"role": "tool", "content": "x" * 9000}
        kept = ai.check_messages({"messages": [ask, call, result]})
        self.assertEqual(len(kept[2]["content"]), ai.RESULT_LIMIT)
        self.assertEqual(ai.for_engine(kept[1])["tool_calls"][0]["function"]["name"], "system__status")
        for bad in ([ask, result], [call, result], [ask, call], [ask, {**call, "action": "x"}, result]):
            with self.assertRaises(ai.Problem):
                ai.check_messages({"messages": bad})

    def test_actions_become_tools(self):
        spec = {"name": "wifi.power", "description": "d", "args": {"on": {"type": "boolean"}}}
        tool = ai.as_tool(ai.check_actions({"actions": [spec]})[0])["function"]
        self.assertEqual((tool["name"], tool["parameters"]["required"]), ("wifi__power", ["on"]))
        with self.assertRaises(ai.Problem):
            ai.check_actions({"actions": [{"name": "rm -rf", "description": ""}]})


class AgentList(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        before, ai.STATE = ai.STATE, pathlib.Path(self.tmp.name)
        self.addCleanup(setattr, ai, "STATE", before)

    def test_created_agents_survive_a_restart(self):
        agents = ai.Agents()
        agents.save({"name": "Night Watch!", "job": "Checks the heat.", "actions": ["system.status", "system.status"]})
        agents.delete("writer")
        again = ai.Agents()
        self.assertEqual(again.get("night-watch")["actions"], ["system.status"])
        with self.assertRaises(ai.Problem):
            again.get("writer")

    def test_refuses_bad_or_confusing_agents(self):
        agents = ai.Agents()
        good = {"name": "Helper", "job": "Helps.", "actions": []}
        for change in ({"name": ""}, {"name": "files AGENT"}, {"name": "Master agent"}, {"job": "x" * 401}, {"actions": ["rm -rf"]},
                       {"actions": [{}]}, {"name": "a\u202eb"}, {"enabled": 1}, {"id": "nobody"}, {"id": 3}):
            with self.assertRaises(ai.Problem, msg=change):
                agents.save({**good, **change})
        for i in range(ai.MAX_AGENTS - len(ai.FIRST_AGENTS)):
            agents.save({**good, "name": f"Helper {i}"})
        with self.assertRaises(ai.Problem):
            agents.save(good)

    def test_new_agents_join_a_changed_list_once(self):
        (ai.STATE / "agents.json").write_text(json.dumps({"agents": [ai.FIRST_AGENTS[0]]}))
        agents = ai.Agents()
        self.assertEqual([a["id"] for a in agents.describe()], ["system", "home"])
        agents.delete("home")
        self.assertEqual([a["id"] for a in ai.Agents().describe()], ["system"])

    def test_a_damaged_list_is_kept_aside(self):
        (ai.STATE / "agents.json").write_text("{oops")
        self.assertEqual(len(ai.Agents().describe()), len(ai.FIRST_AGENTS))
        self.assertTrue((ai.STATE / "agents.json.damaged").exists())

    def test_plan_only_uses_agents_that_are_on(self):
        engine, sent = ai.Engine.__new__(ai.Engine), []
        agents = [{**a, "enabled": a["id"] != "files"} for a in ai.FIRST_AGENTS]
        def constrained(prompt, text, limits, read, send):
            self.assertNotIn("Files agent", prompt + limits["grammar"])
            return read("Is it hot? => System agent\nand then say hi => Writer agent")
        engine.constrained = constrained
        engine.plan("Is it hot?\nand then say hi", agents, sent.append)
        self.assertEqual(sent, [{"plan": [{"agent": "system", "task": "Is it hot?"}, {"agent": "writer", "task": "Say hi"}]}])
        with self.assertRaises(ai.Problem):
            engine.plan("x", [{**a, "enabled": False} for a in agents], sent.append)

    def test_plan_grammar_holds_the_request_and_quotes_it(self):
        g = ai.plan_grammar('say "a\\b" now', ai.FIRST_AGENTS[:1])
        self.assertEqual(g.splitlines()[3:], [r'''w0 ::= "say" ( " " | end "\n" ) w1''', r'''w1 ::= "\"a\\b\"" ( " " | end "\n" ) w2''', 'w2 ::= "now" end'])
        for bad in ("say it", "say it => Nobody", "and => System agent"):
            with self.assertRaises(ValueError):
                ai.read_plan(bad, ai.FIRST_AGENTS)

    def test_an_agent_is_only_offered_its_own_actions(self):
        offered = []
        handler = ai.Handler.__new__(ai.Handler)
        handler.agents = ai.Agents()
        handler.engine = type("E", (), {"chat": lambda self, m, a, send, prompt="": offered.append([x["name"] for x in a])})()
        body = {"messages": [{"role": "user", "content": "hi"}],
                "actions": [{"name": n, "description": "", "args": {}} for n in ("system.status", "system.restart")]}
        handler.chat({**body, "agent": "system"})
        self.assertEqual(offered, [["system.status"]])
        with self.assertRaises(ai.Problem):
            handler.chat({**body, "agent": "nobody"})


class Leaving(unittest.TestCase):
    """The engine must stop as soon as the reader leaves, even before the first word."""

    def serve(self, reply):
        path = pathlib.Path(tempfile.mkdtemp(dir="/tmp")) / "e.sock"
        server = socket.socket(socket.AF_UNIX)
        server.bind(str(path))
        server.listen()
        self.addCleanup(server.close)
        self.stopped = threading.Event()

        def engine():
            conn, _ = server.accept()
            conn.recv(65536)
            reply(conn)
            while conn.recv(4096):
                pass
            self.stopped.set()
        threading.Thread(target=engine, daemon=True).start()
        e = ai.Engine.__new__(ai.Engine)
        e.sock, e.state, e.chatting = path, "ready", threading.Lock()
        e.can_act = lambda: False
        return e

    def test_leaving_while_the_model_is_still_reading(self):
        engine, sent = self.serve(lambda conn: None), []

        def send(event):
            sent.append(event)
            if len(sent) > 2:
                raise ai.ReaderGone
        with mock.patch.object(ai.Watch, "every", 0.05), self.assertRaises(ai.ReaderGone):
            engine.chat([{"role": "user", "content": "hi"}], [], send)
        self.assertEqual(sent, [None, "", ""])
        self.assertTrue(self.stopped.wait(2))
        self.assertFalse(engine.chatting.locked())

    def test_a_slow_answer_still_arrives(self):
        def reply(conn):
            time.sleep(0.3)
            event = {"choices": [{"delta": {"content": "hello"}, "finish_reason": "stop"}]}
            conn.sendall(b"HTTP/1.0 200 OK\r\n\r\ndata: " + json.dumps(event).encode() + b"\n\n")
            conn.shutdown(socket.SHUT_WR)
        engine, sent = self.serve(reply), []
        with mock.patch.object(ai.Watch, "every", 0.05):
            engine.chat([{"role": "user", "content": "hi"}], [], sent.append)
        self.assertIn("", sent)
        self.assertEqual([e for e in sent if e][0], {"text": "hello"})
        self.assertTrue([e for e in sent if e][-1]["done"])


class Downloads(unittest.TestCase):
    def setUp(self):
        self.entry = {"id": "m", "name": "M", "url": "https://x.test/m", "sha256": hashlib.sha256(DATA).hexdigest()}
        pathlib.Path(os.environ["TAURUS_AI_CATALOGS"]).write_text(json.dumps({"models": [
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

    def test_only_marked_models_may_suggest_actions(self):
        engine = ai.Engine(self.models)
        engine.model = "m"
        self.assertFalse(engine.can_act())
        self.models.catalog["m"]["actions"] = True
        self.assertTrue(engine.can_act())

    def test_refuses_when_memory_is_short(self):
        self.fetch(FakeResponse(DATA, 200, len(DATA)))
        with mock.patch.object(ai, "available_memory", return_value=10 ** 8), self.assertRaises(ai.Problem) as e:
            ai.Engine(self.models).start("m")
        self.assertEqual(e.exception.code, "not_enough_memory")


if __name__ == "__main__":
    unittest.main()
