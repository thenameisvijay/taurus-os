"""Runs the service against pretend devices that speak the real protocols.
Needs the libraries, so run it on a device with Taurus OS: python3 home/test_home.py"""
import asyncio
import http.server
import importlib.machinery
import importlib.util
import json
import os
import pathlib
import socket
import ssl
import struct
import subprocess
import tempfile
import threading
import unittest

os.environ["TAURUS_HOME_BROADCAST"] = "127.0.0.1"
TMP = tempfile.TemporaryDirectory()
os.environ["TAURUS_HOME_STATE"] = TMP.name
loader = importlib.machinery.SourceFileLoader("taurus_home", str(pathlib.Path(__file__).with_name("taurus-home")))
home = importlib.util.module_from_spec(importlib.util.spec_from_loader("taurus_home", loader))
loader.exec_module(home)
home.LOOK = 2


def xor(data, back=False):
    key, out = 171, bytearray()
    for b in data:
        out.append(b ^ key)
        key = b if back else out[-1]
    return bytes(out)


class KasaPlug:
    def __init__(self):
        self.on = 0
        udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        udp.bind(("127.0.0.1", 9999))
        tcp = socket.create_server(("127.0.0.1", 9999))
        threading.Thread(target=self.discover, args=(udp,), daemon=True).start()
        threading.Thread(target=self.talk, args=(tcp,), daemon=True).start()

    def answer(self, q):
        out = {}
        for module, calls in q.items():
            out[module] = {}
            for name, args in calls.items():
                if (module, name) == ("system", "get_sysinfo"):
                    out[module][name] = {"err_code": 0, "sw_ver": "1.0", "hw_ver": "1.0", "model": "HS100(UK)", "deviceId": "8006AA", "oemId": "0", "hwId": "0",
                                         "mac": "50:C7:BF:00:00:01", "rssi": -50, "alias": "Kitchen\u202e plug", "relay_state": self.on, "on_time": 0,
                                         "active_mode": "none", "feature": "TIM", "updating": 0, "led_off": 0, "type": "IOT.SMARTPLUGSWITCH", "dev_name": "Plug"}
                elif (module, name) == ("system", "set_relay_state"):
                    self.on = args["state"]
                    out[module][name] = {"err_code": 0}
                elif module == "time":
                    out[module][name] = {"err_code": 0, "index": 39, "year": 2026, "month": 1, "mday": 1, "hour": 1, "min": 1, "sec": 1}
                else:
                    out[module][name] = {"err_code": -1, "err_msg": "module not support"}
        return xor(json.dumps(out).encode())

    def discover(self, s):
        while True:
            data, who = s.recvfrom(4096)
            s.sendto(self.answer({"system": {"get_sysinfo": {}}}), who)

    def talk(self, server):
        while True:
            c, _ = server.accept()
            threading.Thread(target=self.one, args=(c,), daemon=True).start()

    def one(self, c):
        with c:
            while head := c.recv(4, socket.MSG_WAITALL):
                body = self.answer(json.loads(xor(c.recv(struct.unpack(">I", head)[0], socket.MSG_WAITALL), True)))
                c.sendall(struct.pack(">I", len(body)) + body)


class WizBulb:
    def __init__(self):
        self.pilot = {"mac": "a8bb50000001", "rssi": -60, "state": False, "sceneId": 0, "temp": 2700, "dimming": 50}
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.bind(("127.0.0.1", 38899))
        threading.Thread(target=self.run, args=(s,), daemon=True).start()

    def run(self, s):
        while True:
            data, who = s.recvfrom(4096)
            q = json.loads(data)
            m, result = q["method"], {"success": True}
            if m == "registration":
                result["mac"] = self.pilot["mac"]
            elif m == "getPilot":
                result = self.pilot
            elif m in ("setPilot", "setState"):
                self.pilot.update(q["params"])
            elif m == "getSystemConfig":
                result = {"mac": self.pilot["mac"], "moduleName": "ESP01_SHRGB1C_31", "fwVersion": "1.25.0", "homeId": 1, "roomId": 1}
            elif m == "getModelConfig":
                result = {"ps": 1, "cctRange": [2200, 2700, 6500, 6500]}
            s.sendto(json.dumps({"method": m, "env": "pro", "result": result}).encode(), who)


class Web(http.server.BaseHTTPRequestHandler):
    log_message = lambda *_: None
    plug, lamp, hue, pressed = {"output": False}, {"output": True, "brightness": 80}, {"on": False, "bri": 254, "reachable": True}, False

    def out(self, body):
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        p = self.path
        self.out({"/shelly": {"gen": 2, "mac": "AABBCC", "name": None},
                  "/rpc/Shelly.GetConfig": {"sys": {}, "switch:0": {"id": 0, "name": "Heater"}, "light:0": {"id": 0, "name": None}},
                  "/rpc/Switch.GetStatus?id=0": Web.plug, "/rpc/Light.GetStatus?id=0": Web.lamp,
                  "/api/0/config": {"bridgeid": "001788FFFE"},
                  "/api/key1/lights": {"3": {"name": "Living room lamp", "type": "Dimmable light", "state": Web.hue}},
                  "/api/key1/lights/3": {"state": Web.hue}}[p])

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/rpc":
            target = Web.plug if body["method"] == "Switch.Set" else Web.lamp
            what = {k: v for k, v in body["params"].items() if k != "id"}
            target.update({"output" if k == "on" else k: v for k, v in what.items()})
            self.out({"id": 1, "result": {}})
        else:
            self.out([{"success": {"username": "key1"}}] if Web.pressed else [{"error": {"type": 101}}])

    def do_PUT(self):
        Web.hue.update(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.out([{"success": {}}])


def web(tls=False):
    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Web)
    if tls:
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", TMP.name + "/k", "-out", TMP.name + "/c", "-days", "2", "-subj", "/CN=hue"],
                       check=True, capture_output=True)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(TMP.name + "/c", TMP.name + "/k")
        s.socket = context.wrap_socket(s.socket, server_side=True)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return f"127.0.0.1:{s.server_port}"


class Everything(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.plug, cls.bulb = KasaPlug(), WizBulb()
        # The real search listens on the port the pretend bulb already has on this computer.
        from pywizlight import discovery, models
        async def found(**_):
            return [models.DiscoveredBulb("127.0.0.1", "a8bb50000001")]
        discovery.find_wizlights = found
        os.environ["TAURUS_HOME_TEST_SHELLY"], os.environ["TAURUS_HOME_TEST_HUE"] = web(), web(tls=True)

    def setUp(self):
        pathlib.Path(TMP.name, "home.json").unlink(missing_ok=True)
        Web.pressed = False

    async def test_find_switch_dim_rename(self):
        h = home.Home()
        found = await h.find()
        self.assertIn("Found 4 devices", found["message"])
        self.assertIn("round button", found["message"])
        Web.pressed = True
        self.assertEqual((await h.find())["message"], "Found 5 devices.")
        d = {x["name"]: x for x in (await home.Home().list())["devices"]}   # Read back from the file.
        self.assertEqual(set(d), {"Kitchen plug", "Light 1", "Light 2", "Heater", "Living room lamp"})
        self.assertTrue(all(x["reachable"] for x in d.values()), d)
        kitchen = d["Kitchen plug"]["id"]
        self.assertEqual((d["Kitchen plug"]["kind"], d["Kitchen plug"]["can_dim"], d["Kitchen plug"]["on"]), ("plug", False, False))
        r = await h.switch(kitchen, True)
        self.assertEqual((self.plug.on, r["undo"]), (1, {"device": kitchen, "on": False}))
        await h.switch(**r["undo"])
        self.assertEqual(self.plug.on, 0)
        with self.assertRaises(home.Problem):
            await h.dim(kitchen, 30)

        wiz = next(x for x in d.values() if x["make"] == "WiZ")
        r = await h.dim(wiz["id"], 30)
        self.assertTrue(self.bulb.pilot["state"])
        self.assertAlmostEqual(self.bulb.pilot["dimming"], 30, delta=2)
        await h.dim(**r["undo"])
        self.assertFalse(self.bulb.pilot["state"])

        await h.switch(d["Heater"]["id"], True)
        self.assertTrue(Web.plug["output"])
        shelly = next(x for x in d.values() if x["make"] == "Shelly" and x["can_dim"])
        r = await h.dim(shelly["id"], 25)
        self.assertEqual((Web.lamp["brightness"], r["undo"]["level"]), (25, 80))
        await h.dim(d["Living room lamp"]["id"], 50)
        self.assertEqual((Web.hue["on"], Web.hue["bri"]), (True, 127))

        await h.rename(wiz["id"], "Desk light")
        with self.assertRaises(home.Problem):
            await h.rename(kitchen, "desk LIGHT")
        await h.find()
        self.assertIn("Desk light", [x["name"] for x in (await h.list())["devices"]])
        self.assertEqual(os.stat(h.file).st_mode & 0o777, 0o600)

    async def test_a_missing_device_is_explained(self):
        h = home.Home()
        h.saved = {"devices": {"shelly-x-switch0": {"name": "Gone", "make": "Shelly", "address": "127.0.0.1:1", "part": "switch:0", "light": False, "dim": False}}, "accounts": {}}
        self.assertFalse((await h.list())["devices"][0]["reachable"])
        with self.assertRaisesRegex(home.Problem, "Gone did not answer"):
            await h.switch("shelly-x-switch0", True)


if __name__ == "__main__":
    unittest.main()
