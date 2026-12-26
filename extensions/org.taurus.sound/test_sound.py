"""Run with: python3 -m unittest discover -s extensions/org.taurus.sound"""
import importlib.machinery
import importlib.util
import pathlib
import unittest

loader = importlib.machinery.SourceFileLoader("sound", str(pathlib.Path(__file__).with_name("bin") / "sound"))
sound = importlib.util.module_from_spec(importlib.util.spec_from_loader("sound", loader))
loader.exec_module(sound)


def node(number, name, kind, **props):
    return {"id": number, "type": "PipeWire:Interface:Node", "info": {
        "props": {"node.name": name, "node.description": name.title(), "media.class": kind, **props}}}


def default(**names):
    return {"id": 9, "type": "PipeWire:Interface:Metadata", "props": {"metadata.name": "default"},
            "metadata": [{"key": k, "value": {"name": v}} for k, v in names.items()]}


class Describe(unittest.TestCase):
    def test_finds_devices_and_the_ones_in_use(self):
        d = sound.describe([node(3, "tv", "Audio/Sink"), node(4, "bar", "Audio/Sink", **{"api.bluez5.address": "AA:BB"}),
                            node(5, "mic", "Audio/Source"), node(6, "app", "Stream/Output/Audio"),
                            default(**{"default.audio.sink": "bar", "default.audio.source": "mic"})])
        self.assertEqual([(o["id"], o["current"]) for o in d["outputs"]], [("bar", True), ("tv", False)])
        self.assertEqual(d["outputs"][0]["bluetooth"], "AA:BB")
        self.assertEqual([i["id"] for i in d["inputs"]], ["mic"])

    def test_without_a_microphone_the_speaker_is_not_offered_as_one(self):
        d = sound.describe([node(3, "tv", "Audio/Sink"), node(7, "auto_null", "Audio/Sink"),
                            default(**{"default.audio.sink": "tv", "default.audio.source": "tv"})])
        self.assertEqual(d["inputs"], [])
        self.assertEqual(len(d["outputs"]), 1)

    def test_a_microphone_is_used_even_if_none_was_chosen(self):
        d = sound.describe([node(3, "tv", "Audio/Sink"), node(5, "mic", "Audio/Source"),
                            default(**{"default.audio.sink": "tv", "default.audio.source": "tv"})])
        self.assertTrue(d["inputs"][0]["current"])

    def test_a_headset_microphone_is_matched_by_its_name(self):
        d = sound.describe([node(5, "bluez_input.AC:BF:71:00:11:22", "Audio/Source"), node(6, "bluez_output.AC_BF_71_00_11_22.1", "Audio/Sink")])
        self.assertEqual([d["inputs"][0]["bluetooth"], d["outputs"][0]["bluetooth"]], ["AC:BF:71:00:11:22"] * 2)

    def test_reads_volume(self):
        self.assertEqual(sound.read_volume("Volume: 0.35 [MUTED]\n"), {"volume": 35, "muted": True})
        self.assertEqual(sound.read_volume(None), {"volume": None, "muted": False})


if __name__ == "__main__":
    unittest.main()
