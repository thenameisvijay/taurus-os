"""Run with: python3 -m unittest discover -s extensions/org.taurus.files"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

PROGRAM = pathlib.Path(__file__).with_name("bin") / "files"


class Files(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = pathlib.Path(self.tmp.name).resolve() / "home"
        (self.home / "Downloads").mkdir(parents=True)
        (self.home / ".ssh").mkdir()
        (self.home / "Downloads/a.txt").write_text("one")
        self.outside = self.home.parent / "outside.txt"
        self.outside.write_text("keep")

    def run_it(self, *args):
        r = subprocess.run([sys.executable, PROGRAM, *args], capture_output=True, text=True, env={**os.environ, "HOME": str(self.home)})
        return json.loads(r.stdout)

    def test_trash_and_restore(self):
        out = self.run_it("trash", "~/Downloads/a.txt")
        self.assertFalse((self.home / "Downloads/a.txt").exists())
        self.assertIn("Restored", self.run_it("restore", out["undo"]["item"])["message"])
        self.assertEqual((self.home / "Downloads/a.txt").read_text(), "one")

    def test_same_name_twice_and_no_overwrite_on_restore(self):
        first = self.run_it("trash", "Downloads/a.txt")["undo"]["item"]
        (self.home / "Downloads/a.txt").write_text("two")
        self.assertIn("already there", self.run_it("restore", first)["error"])
        self.assertNotEqual(self.run_it("trash", "Downloads/a.txt")["undo"]["item"], first)
        self.run_it("restore", first)
        self.assertEqual((self.home / "Downloads/a.txt").read_text(), "one")

    def test_stays_inside_home(self):
        (self.home / "link").symlink_to(self.home.parent)
        for bad in ("/etc/passwd", "../outside.txt", "Downloads/../../outside.txt", "link/outside.txt", ".", "..", "~", ".ssh", "Downloads/../.ssh"):
            self.assertIn("error", self.run_it("trash", bad), bad)
        self.assertIn("error", self.run_it("list", "/etc"))
        self.assertTrue(self.outside.exists() and (self.home / ".ssh").exists())

    def test_link_is_trashed_not_its_target(self):
        (self.home / "shortcut").symlink_to(self.outside)
        self.assertIn("message", self.run_it("trash", "shortcut"))
        self.assertTrue(self.outside.exists())

    def test_list_hides_hidden_files(self):
        self.assertEqual([i["name"] for i in self.run_it("list", ".")["items"]], ["Downloads"])


if __name__ == "__main__":
    unittest.main()
