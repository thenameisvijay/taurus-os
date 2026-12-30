#!/usr/bin/env python3
"""Run Taurus OS on a development machine with made-up Raspberry Pi readings.

Usage: python3 dev/simulate.py [your-extensions-dir]   then open http://127.0.0.1:7070
"""
import json, math, os, pathlib, random, shutil, subprocess, sys, tempfile, time

ROOT = pathlib.Path(__file__).resolve().parent.parent
core = ROOT / "core/taurusd"
subprocess.run(["cargo", "build", "--manifest-path", str(core / "Cargo.toml")], check=True)

with tempfile.TemporaryDirectory(prefix="taurus-sim-") as tmp:
    sim = pathlib.Path(tmp)

    def put(rel, text):
        p = sim / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        q = p.with_name(p.name + ".new")
        q.write_text(text)
        q.replace(p)

    busy = idle = 0
    def step(t):
        global busy, idle
        load = 0.25 + 0.2 * math.sin(t / 9) + random.random() * 0.1
        busy += int(400 * load); idle += int(400 * (1 - load))
        put("proc/stat", f"cpu  {busy} 0 0 {idle} 0 0 0 0 0 0\n")
        put("proc/meminfo", f"MemTotal: 4147200 kB\nMemAvailable: {int(2900000 - 500000 * load)} kB\nSwapTotal: 2097152 kB\nSwapFree: 2097152 kB\n")
        put("sys/class/thermal/thermal_zone0/temp", f"{int(48000 + 20000 * load)}\n")
        put("proc/uptime", f"{t + 4000:.2f} 0\n")
        put("sys/block/mmcblk0/stat", f"1 0 8 0 1 0 {int(180000 + t * 40)} 0 0 0 0\n")

    put("proc/pressure/memory", "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\n")
    put("proc/device-tree/model", "Raspberry Pi 5 Model B\0")
    put("proc/sys/kernel/osrelease", "6.18-simulated\n")
    put("taurus-sim/df", "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/mmcblk0p2 61000000 5200000 53000000 9% /\n")
    step(0)
    # Actions that need the real device use a pretend one. Reading the machine itself stays real.
    shutil.copytree(ROOT / "extensions", sim / "extensions")
    for ext in ("org.taurus.system", "org.taurus.wireless", "org.taurus.sound", "org.taurus.home"):
        path = sim / "extensions" / ext / "extension.json"
        m = json.loads(path.read_text())
        for c in m["capabilities"]:
            if c.get("runs_as") == "system" or ext in ("org.taurus.sound", "org.taurus.home") or c["name"] in ("network.status", "region.status", "system.health", "system.programs", "system.problems", "system.end-program"):
                c.pop("runs_as", None)
                c["exec"] = [str(ROOT / "dev/pretend-device"), c["name"], *[a for a in c["exec"] if a.startswith("{")]]
        path.write_text(json.dumps(m))
    (sim / "etc").mkdir(exist_ok=True)
    (sim / "etc/localtime").symlink_to("/usr/share/zoneinfo/Europe/London")
    put("taurus.json", json.dumps({"ui_dir": str(ROOT / "shell/ui"), "state_dir": tmp, "ai_socket": str(sim / "ai.sock"), "extension_dirs": [str(sim / "extensions"), *sys.argv[1:]]}))
    ai = subprocess.Popen([sys.executable, str(ROOT / "dev/pretend-ai"), str(sim / "ai.sock")], env={**os.environ, "TAURUS_AI_STATE": tmp})
    p = subprocess.Popen([str(core / "target/debug/taurusd"), str(sim / "taurus.json")], env={**os.environ, "TAURUS_SYSROOT": tmp})
    try:
        t = 0
        while p.poll() is None:
            t += 1; step(t); time.sleep(1)
    finally:
        p.terminate()
        ai.terminate()
