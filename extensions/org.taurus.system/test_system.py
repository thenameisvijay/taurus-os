"""Run with: python3 -m unittest discover -s extensions/org.taurus.system"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import unittest

PROGRAM = pathlib.Path(__file__).parent / "bin/system"


class System(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = pathlib.Path(t.name)
        (self.root / "proc").mkdir()
        # A stand-in for systemctl: everything runs, except what the test says.
        self.down = self.root / "down"
        self.down.write_text("")
        fake = self.root / "bin/systemctl"
        self.put("bin/systemctl", f'#!/bin/sh\n[ "$1" = --failed ] && {{ echo "[]"; exit; }}\ngrep -qx "$2" "{self.down}" && echo inactive || echo active\n')
        fake.chmod(0o755)

    def put(self, path, text):
        p = self.root / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)

    def ask(self, *args, root=None):
        r = subprocess.run([sys.executable, str(PROGRAM), *args], capture_output=True, text=True, timeout=30,
                           env={"PATH": f"{self.root / 'bin'}:{os.environ['PATH']}", "TAURUS_SYSROOT": str(root or self.root)})
        self.assertTrue(r.stdout, r.stderr)
        return json.loads(r.stdout)

    def checks(self):
        return {c["name"]: c["state"] for c in self.ask("health")["checks"]}

    def test_unknown_is_not_good(self):
        found = self.checks()
        for name in ("Memory limits", "SD card", "Power supply"):
            self.assertEqual(found[name], "unknown", name)

    def test_good_and_bad(self):
        self.put("sys/fs/cgroup/cgroup.controllers", "cpuset cpu io memory pids\n")
        self.put("sys/fs/ext4/mmcblk0p2/errors_count", "0\n")
        self.put("sys/class/hwmon/hwmon1/name", "rpi_volt\n")
        self.put("sys/class/hwmon/hwmon1/in0_lcrit_alarm", "0\n")
        self.put("var/lib/apt/periodic/unattended-upgrades-stamp", "")
        self.put("var/lib/apt/periodic/update-stamp", "")
        self.assertNotIn("warn", {v for k, v in self.checks().items() if k != "Storage space"})
        self.put("sys/fs/cgroup/cgroup.controllers", "cpuset cpu io pids\n")   # As on a Pi before the fix.
        self.put("sys/fs/ext4/mmcblk0p2/errors_count", "3\n")
        self.put("sys/class/hwmon/hwmon1/in0_lcrit_alarm", "1\n")
        self.put("run/reboot-required", "")
        self.down.write_text("taurus-firewall.service\n")
        old = time.time() - 20 * 86400
        os.utime(self.root / "var/lib/apt/periodic/update-stamp", (old, old))
        found = self.checks()
        for name in ("Memory limits", "SD card", "Power supply", "Firewall", "Security updates", "Restart"):
            self.assertEqual(found[name], "warn", name)
        self.assertEqual(len([w for w in self.ask("problems")["warnings"] if not w.startswith("Storage")]), 6)

    def stat(self, pid, name, state="S", pages=1000):
        self.put(f"proc/{pid}/stat", f"{pid} ({name}) {state} 1 1 1 0 -1 0 0 0 0 0 5 5 0 0 20 0 1 0 777 9999 {pages} 0 0")

    def test_lists_programs(self):
        self.stat(50, "odd) (name", "Z")
        self.stat(51, "kworker/0:1", pages=0)
        self.stat(52, "llama-server", "R", 90000)
        r = self.ask("programs")
        self.assertEqual([(p["id"], p["label"], p["state"]) for p in r["programs"]], [(52, "AI model", "Running"), (50, "odd) (name", "Ended")])

    def test_wrong_name_is_left_alone(self):
        self.stat(60, "editor")
        self.assertIn("not running any more", self.ask("end-program", "60", "other")["error"])
        self.assertIn("not running any more", self.ask("end-program", "61", "editor")["error"])

    @unittest.skipUnless(pathlib.Path("/proc/self/stat").exists() and os.getuid() >= 1000, "needs Linux and an ordinary user")
    def test_ends_real_programs(self):
        for command in ("sleep 60", "trap '' TERM; while :; do sleep 1; done"):   # The second refuses to go politely.
            p = subprocess.Popen(["python3", "-c", "import signal,time\n" + ("signal.signal(15, signal.SIG_IGN)\n" if "trap" in command else "") + "time.sleep(60)"])
            time.sleep(0.5)
            self.assertIn("was ended", self.ask("end-program", str(p.pid), pathlib.Path(f"/proc/{p.pid}/comm").read_text().strip(), root="/").get("message", ""))
            p.wait(5)
        self.assertIn("error", self.ask("end-program", "1", pathlib.Path("/proc/1/comm").read_text().strip(), root="/"))


if __name__ == "__main__":
    unittest.main()
