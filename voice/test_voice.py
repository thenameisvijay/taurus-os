"""Run with: python3 -m unittest discover -s voice   (needs numpy)"""
import importlib.machinery
import importlib.util
import io
import json
import pathlib
import shutil
import types
import unittest

loader = importlib.machinery.SourceFileLoader("taurus_voice", str(pathlib.Path(__file__).with_name("taurus-voice")))
voice = importlib.util.module_from_spec(importlib.util.spec_from_loader("taurus_voice", loader))
loader.exec_module(voice)


class Trimming(unittest.TestCase):
    def test_quiet_ends_go_and_speech_stays(self):
        rng = voice.np.random.default_rng(1)
        speech = 0.3 * voice.np.sin(voice.np.arange(16000) / 5)
        sound = rng.normal(0, 0.003, 16000 * 4)
        sound[24000:40000] += speech
        left = voice.trim(sound.astype("float32"))
        self.assertTrue(16000 <= len(left) <= 16000 + 6400, len(left))


class Name(unittest.TestCase):
    def test_finds_the_name_and_what_follows(self):
        for text, rest in (("Hey Taurus, turn off the lamp.", "turn off the lamp."), ("Torus.", ""), ("Aetaurus turned off the lamp.", "turned off the lamp."), ("Tories turn it up", "turn it up"), ("Hi, Taurus! What's new?", "What's new?")):
            self.assertEqual(voice.after_name(text), rest, text)
        self.assertEqual(voice.after_name("Hi tourists, dim the light", True), "dim the light")
        self.assertEqual(voice.after_name("Heat taurus", True), "")

    def test_ignores_what_only_sounds_alike(self):
        for text in ("He tore us apart in the final.", "Hey Boris, are you coming?", "Hi Doris, thank you.", "Hey, the horses are out.", "The store is closing.", "The chorus sang.", "", "..."):
            self.assertIsNone(voice.after_name(text, True), text)


@unittest.skipUnless(shutil.which("espeak-ng"), "needs espeak-ng")
class ChosenName(unittest.TestCase):
    def test_any_name_is_found_by_its_sounds(self):
        for name, text, rest in (("Computer", "Computer, lights off.", "lights off"), ("hey Jarvis", "Hey Jarvis. What time is it?", "What time is it"), ("Friday", "Fry day turn it up", "turn it up"), ("Emma", "Hey Emma, dim the lamp", "dim the lamp"), ("Computer", "Hi computer", "")):
            self.assertEqual(voice.Name(name).after(text), rest, text)
        for name, text in (("Computer", "The commuter train is late."), ("Jarvis", "Hey, the service is slow."), ("Emma", "Emma is here."), ("Friday", "It was fried."), ("Computer", "...")):
            self.assertIsNone(voice.Name(name).after(text), text)

    def test_a_greeting_written_as_part_of_the_name(self):
        nova = voice.Name("Nova")
        self.assertEqual(nova.after("Hanova, turn off the light", True), "turn off the light")
        self.assertIsNone(nova.after("Hanova is a city"))
        self.assertIsNone(nova.after("Hey, never mind.", True))

    def test_names_that_cannot_work_are_refused(self):
        for name in ("a", "12", "one two three four", "тaurus", "x; rm -rf", "Bob\n@NAME", "n" * 40):
            if name.startswith("Bob"):
                self.assertNotIn("\n", "".join(voice.Name("Bob\nNow").keywords))
                continue
            with self.assertRaises(ValueError, msg=name):
                voice.Name(name)
        self.assertEqual(voice.Name("").text, "Taurus")
        self.assertTrue(voice.Name("Max").greeting)
        self.assertFalse(voice.Name("Computer").greeting)


class Words(unittest.TestCase):
    def test_reads_aloud_only_what_makes_sense(self):
        self.assertEqual(voice.sentences("**Hot**: 58°C.\n- one\n- see https://a.b/c\n```rm```"),
                         ["Hot:", "58 degrees.", "one", "see a link", "There is some code on the screen."])
        self.assertEqual(voice.sentences("😀 …"), [])


class Orders(unittest.TestCase):
    def setUp(self):
        self.out = io.StringIO()
        self.v = voice.Voice(types.SimpleNamespace(name=voice.Name()), voice.Mouth(), self.out)

    def told(self):
        return [json.loads(line) for line in self.out.getvalue().splitlines()]

    def test_hush_forgets_everything_planned(self):
        self.v.take({"wake": True})
        self.v.take({"say": "One. Two.", "listen": True})
        self.assertEqual(self.v.lines.qsize(), 3)
        self.v.take({"hush": True})
        self.assertTrue(self.v.lines.empty())
        self.assertEqual(self.told(), [{"state": "waiting"}])

    def test_only_the_name_asks_for_more_and_a_near_miss_stays_silent(self):
        self.v.wake = True
        self.v.understood("He tore us apart", "NAME", 0)
        self.v.understood("Hey Taurus.", "GREETING", 0)
        self.assertEqual(self.told(), [{"state": "waiting"}, {"woke": True}])
        self.assertEqual([self.v.lines.get(), self.v.lines.get()], ["Yes?", None])

    def test_one_breath(self):
        self.v.understood("Taurus, what time is it?", "NAME", 0)
        self.assertEqual(self.told()[-1], {"heard": "what time is it?"})


if __name__ == "__main__":
    unittest.main()
