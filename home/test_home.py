"""Runs the service against pretend devices that speak the real protocols.
Needs the libraries, so run it on a device with Taurus OS: python3 home/test_home.py"""
import asyncio
import hashlib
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
import time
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


class Tapo(http.server.BaseHTTPRequestHandler):
    """A Tapo switch with TP-Link's real login. Like some real ones, it keeps one login only: a new one throws the last out."""
    log_message = lambda *_: None
    protocol_version = "HTTP/1.1"
    scheme, on, logins, session, refuses, port = "KLAP", False, 0, None, 0, 0
    sha = staticmethod(lambda b: hashlib.sha256(b).digest())
    account = sha(b"".join(hashlib.sha1(t).digest() for t in (b"Me@x", b"yes")))

    def out(self, status, body=b"", cookie=None):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        if cookie:
            self.send_header("Set-Cookie", f"TP_SESSIONID={cookie};TIMEOUT=86400")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        body, sha, cls = self.rfile.read(int(self.headers["Content-Length"])), self.sha, type(self)
        if self.path == "/app":   # The older login, which some firmware announces and then refuses.
            return self.out(200, b'{"error_code": 1003}')
        cookie = (self.headers.get("Cookie") or "").partition("TP_SESSIONID=")[2].split(";")[0]
        if self.path == "/app/handshake1":
            cls.logins += 1
            cls.session = (str(cls.logins), body, os.urandom(16))
            time.sleep(0.1)   # Long enough for a second login to get in between.
            return self.out(200, cls.session[2] + sha(body + cls.session[2] + self.account), cls.session[0])
        name, local, remote = cls.session
        if cookie != name or cls.refuses:
            cls.refuses = max(0, cls.refuses - 1)
            return self.out(403)
        if self.path == "/app/handshake2":
            return self.out(200 if body == sha(remote + local + self.account) else 403)
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        base, count = local + remote + self.account, struct.pack(">i", int(self.path.partition("seq=")[2]))
        cipher = Cipher(algorithms.AES(sha(b"lsk" + base)[:16]), modes.CBC(sha(b"iv" + base)[:12] + count))
        d = cipher.decryptor()
        plain = d.update(body[32:]) + d.finalize()
        asked = json.loads(plain[:-plain[-1]])
        many = asked["method"] == "multipleRequest"
        answers = [{"method": r["method"], **self.answer(r["method"], r.get("params"))} for r in (asked["params"]["requests"] if many else [asked])]
        text = json.dumps({"result": {"responses": answers}, "error_code": 0} if many else answers[0]).encode()
        text += bytes([16 - len(text) % 16]) * (16 - len(text) % 16)
        e = cipher.encryptor()
        sealed = e.update(text) + e.finalize()
        self.out(200, sha(sha(b"ldk" + base)[:28] + count + sealed) + sealed)

    def answer(self, what, args):
        if what == "set_device_info":
            type(self).on = args["device_on"]
            return {"error_code": 0}
        known = {"component_nego": {"component_list": [{"id": "device", "ver_code": 2}]},
                 "get_device_info": {"device_id": "ABC", "type": "SMART.TAPOSWITCH", "model": "S505", "nickname": "SGFsbA==", "device_on": self.on,
                                     "fw_ver": "1.0.2 Build 1", "hw_ver": "1.0", "mac": "AA-BB-CC-00-00-09", "specs": "", "region": "UTC", "time_diff": 0, "ssid": "eA==", "rssi": -40, "signal_level": 3}}
        return {"result": known[what], "error_code": 0} if what in known else {"error_code": -1008}

    @classmethod
    def start(cls):
        s = http.server.ThreadingHTTPServer(("127.0.0.2", 0), cls)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        udp.bind(("127.0.0.2", 20002))

        def run():
            while True:
                _, who = udp.recvfrom(4096)
                if cls.scheme:
                    udp.sendto(bytes(16) + json.dumps({"error_code": 0, "result": {
                        "device_id": "abc", "owner": "x", "device_type": "SMART.TAPOSWITCH", "device_model": "S505(EU)", "ip": "127.0.0.2", "mac": "AA-BB-CC-00-00-09",
                        "is_support_iot_cloud": True, "obd_src": "tplink", "factory_default": False,
                        "mgt_encrypt_schm": {"is_support_https": False, "encrypt_type": cls.scheme, "http_port": s.server_port, "lv": 2}}}).encode(), who)
        threading.Thread(target=run, daemon=True).start()


class TuyaPlug:
    """Speaks Tuya's local protocol, version 3.3, with the library's own packing."""
    key = "0123456789abcdef"

    def __init__(self):
        self.dps = {"1": False, "2": True, "9": 0}
        server = socket.create_server(("127.0.0.1", 6668))
        threading.Thread(target=self.serve, args=(server,), daemon=True).start()
        threading.Thread(target=self.shout, daemon=True).start()

    def shout(self):
        import tinytuya
        hello = tinytuya.encrypt(json.dumps({"ip": "127.0.0.1", "gwId": "bf00aa11", "version": "3.3"}).encode(), tinytuya.udpkey)
        packet = tinytuya.pack_message(tinytuya.TuyaMessage(0, 0x13, 0, bytes(4) + hello, 0))
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        while True:
            s.sendto(packet, ("127.0.0.1", 6667))
            s.sendto(b"nonsense", ("127.0.0.1", 6667))
            time.sleep(0.3)

    def serve(self, server):
        import tinytuya
        cipher = tinytuya.AESCipher(self.key.encode())
        while True:
            c, _ = server.accept()
            with c:
                while data := c.recv(4096):
                    m = tinytuya.unpack_message(data, no_retcode=True)
                    if m.cmd == tinytuya.CONTROL:
                        self.dps.update(json.loads(cipher.decrypt(m.payload[15:], use_base64=False))["dps"])
                    body = cipher.encrypt(json.dumps({"devId": "bf00aa11", "dps": self.dps}).encode(), use_base64=False)
                    c.sendall(tinytuya.pack_message(tinytuya.TuyaMessage(m.seqno, m.cmd, 0, bytes(4) + body, 0)))


def zigbee_app():
    """The real library with a pretend radio, and one dimmable lamp that answers it."""
    import zigpy.application
    import zigpy.endpoint
    import zigpy.types as t
    import zigpy.zdo.types as zdo

    class App(zigpy.application.ControllerApplication):
        lamp, permitted = {0x0006: 0, 0x0008: 127}, []

        async def send_packet(self, p):
            data = p.data.serialize()
            tsn, command, rest = data[1], data[2], data[3:]
            if data[0] & 3 == 0:   # Read one attribute.
                value = self.lamp[p.cluster_id]
                reply = bytes([0x18, tsn, 1]) + rest[:2] + bytes([0, 0x10 if p.cluster_id == 6 else 0x20, value])
            else:
                if p.cluster_id == 6:
                    self.lamp[6] = command
                else:
                    self.lamp.update({8: rest[0], 6: 1})
                reply = bytes([0x18, tsn, 0x0B, command, 0])
            self.packet_received(t.ZigbeePacket(src=p.dst, src_ep=p.dst_ep, dst=p.src, dst_ep=p.src_ep, profile_id=p.profile_id, cluster_id=p.cluster_id, data=t.SerializableBytes(reply)))

        async def permit(self, time_s=60, node=None):
            self.permitted.append(time_s)
            if time_s:
                self.listener_event("device_initialized", self.join())

        def join(self):
            d = self.add_device(t.EUI64.convert("00:11:22:33:44:55:66:77"), t.NWK(0x1234))
            d.manufacturer, d.model = "IKEA", "Bulb"
            e = d.add_endpoint(1)
            e.profile_id, e.status = 260, zigpy.endpoint.Status.ZDO_INIT
            d.node_desc = zdo.NodeDescriptor(1, 64, 142, 4476, 82, 255, 0, 255, 0)
            e.add_input_cluster(6)
            e.add_input_cluster(8)
            return d

    for name in App.__abstractmethods__:
        if name not in vars(App):
            setattr(App, name, lambda *_a, **_k: None)
    App.__abstractmethods__ = frozenset()
    return App(home.Zigbee.config({"path": "/dev/null"}))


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
        cls.plug, cls.bulb, cls.tuya = KasaPlug(), WizBulb(), TuyaPlug()
        Tapo.start()
        # The real search listens on the port the pretend bulb already has on this computer.
        from pywizlight import discovery, models
        async def found(**_):
            return [models.DiscoveredBulb("127.0.0.1", "a8bb50000001")]
        discovery.find_wizlights = found
        os.environ["TAURUS_HOME_TEST_SHELLY"], os.environ["TAURUS_HOME_TEST_HUE"] = web(), web(tls=True)

    def setUp(self):
        pathlib.Path(TMP.name, "home.json").unlink(missing_ok=True)
        Tapo.scheme = None
        Web.pressed = False

    async def test_find_switch_dim_rename(self):
        h = home.Home()
        found = await h.find()
        self.assertIn("Found 5 devices", found["message"])
        self.assertIn("round button", found["message"])
        Web.pressed = True
        found = await h.find()
        self.assertEqual(found["message"], "Found 6 devices. 1 needs something first. See below.")
        with self.assertRaisesRegex(home.Problem, "not connected yet"):
            await h.switch(found["devices"][0]["id"], True)
        for x in found["devices"]:
            if not x["needs"]:
                await h.connect(x["id"])
        d = {x["name"]: x for x in (await home.Home().list())["devices"] if x["added"]}   # Read back from the file.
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

    async def test_a_tapo_switch_is_listed_with_what_it_needs(self):
        h = home.Home()
        h.everyone = "127.0.0.2"   # The library hears each address once, and the Kasa plug has the first.
        for scheme, account, says in (("KLAP", None, "needs your TP-Link account"), ("TPAP", None, "needs your TP-Link account"), ("KLAP", ("me@x", "no"), "did not accept"),
                                      ("TPAP", ("me@x", "no"), "did not accept"), ("AES", ("me@x", "no"), "did not accept")):
            Tapo.scheme = scheme
            if account:
                await h.account(*account)
            d = next(x for x in (await h.find())["devices"] if x["name"].startswith("Tapo"))
            self.assertEqual((d["name"], d["added"]), ("Tapo S505", False))
            self.assertIn(says, d["needs"])
            with self.assertRaisesRegex(home.Problem, says):
                await h.connect(d["id"])
        Tapo.scheme = None
        self.assertNotIn("Tapo S505", [x["name"] for x in (await h.find())["devices"]])

    async def test_a_tapo_switch_that_keeps_one_login(self):
        h = home.Home()
        h.everywhere = lambda: ["127.0.0.2"] * 3   # As with cable and Wi-Fi: it hears every call and answers each one.
        await h.account(" Me@x ", "yes")
        for scheme, refuses in (("KLAP", 0), ("KLAP", 1), ("AES", 0), ("TPAP", 0)):   # What it announces, and how often it fails first.
            with self.subTest(scheme=scheme, refuses=refuses):
                Tapo.scheme, Tapo.refuses, Tapo.logins = scheme, refuses, 0
                there = [x for x in (await h.find())["devices"] if x["make"] == "TP-Link"]
                self.assertEqual([(x["name"], x["needs"]) for x in there], [("Hall", None)])
                self.assertEqual(Tapo.logins, 1 + refuses)
                hall = there[0]["id"]
                self.assertIn("Connected to Hall", (await h.connect(hall))["message"])
                await h.switch(hall, True)
                self.assertTrue(Tapo.on)
                Tapo.refuses = 1   # The Tapo app logs in at the same moment.
                await h.switch(hall, False)
                self.assertFalse(Tapo.on)
                self.assertEqual([(x["on"], x["reachable"]) for x in (await h.list())["devices"] if x["id"] == hall], [(False, True)])
                await h.forget(hall)
        Tapo.scheme = None

    async def test_tuya_with_its_key(self):
        h, asked = home.Home(), []
        first = next(x for x in (await h.find())["devices"] if x["make"] == "Tuya")
        self.assertIn("Tuya key", first["needs"])

        def fake(region, key, secret):
            asked.append((region, key, secret))
            return {"keys": {"bf00aa11": {"name": "Desk strip", "key": TuyaPlug.key, "category": "cz"}}}
        real, home.fetch_keys = home.fetch_keys, fake
        path = TMP.name + "/keys.sock"
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(path)
        listener.listen()
        os.environ["TAURUS_HOME_KEYS"] = path
        helper = asyncio.create_task(home.serve_keys(listener))
        self.assertIn("1 device", (await h.tuya("eu", "id", "hush"))["message"])
        await helper
        home.fetch_keys = real
        self.assertEqual(asked, [("eu", "id", "hush")])
        self.assertNotIn("hush", h.file.read_text())
        d = {x["name"]: x for x in (await h.find())["devices"] if x["make"] == "Tuya"}
        self.assertEqual(set(d), {"Desk strip 1", "Desk strip 2"})
        one = d["Desk strip 1"]["id"]
        self.assertIn("It is off", (await h.connect(one))["message"])
        await h.switch(one, True)
        self.assertEqual((self.tuya.dps["1"], self.tuya.dps["2"]), (True, True))
        await h.disconnect(one)
        with self.assertRaisesRegex(home.Problem, "not connected"):
            await h.switch(one, False)

    async def test_zigbee_lamp_joins_and_dims(self):
        h, z = home.Home(), None
        with self.assertRaisesRegex(home.Problem, "USB Zigbee radio"):
            await h.pair()
        os.environ["TAURUS_HOME_ZIGBEE"] = "/dev/null"
        try:
            z = h.makes["zigbee"].app = zigbee_app()
            self.assertEqual((await h.pair())["message"], "Connected to IKEA Bulb.")
            self.assertEqual(z.permitted, [home.PAIRING, 0])
            d = next(x for x in (await h.list())["devices"] if x["make"] == "Zigbee")
            self.assertEqual((d["kind"], d["on"], d["level"]), ("light", False, 50))
            await h.dim(d["id"], 30)
            self.assertEqual((z.lamp[6], z.lamp[8]), (1, 76))
            await h.switch(d["id"], False)
            self.assertEqual(z.lamp[6], 0)
        finally:
            del os.environ["TAURUS_HOME_ZIGBEE"]

    async def test_a_missing_device_is_explained(self):
        h = home.Home()
        h.saved = {"devices": {"shelly-x-switch0": {"name": "Gone", "make": "Shelly", "address": "127.0.0.1:1", "part": "switch:0", "light": False, "dim": False}}, "accounts": {}}
        self.assertFalse((await h.list())["devices"][0]["reachable"])
        with self.assertRaisesRegex(home.Problem, "Gone did not answer"):
            await h.switch("shelly-x-switch0", True)


if __name__ == "__main__":
    unittest.main()
