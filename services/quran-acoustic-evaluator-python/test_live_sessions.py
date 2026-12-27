import time
import unittest
from unittest.mock import patch

import numpy as np

from live_sessions import FORGET_AFTER_SECONDS, MAX_TURNS, SAMPLE_RATE, Busy, LiveSessions

WORDS = ("ءِننننَكَ", "ءَںںںتَ")
SECOND = np.zeros(SAMPLE_RATE, dtype=np.float32)


class LiveSessionsTest(unittest.TestCase):
    def setUp(self):
        self.now, self.heard, self.asked = 0.0, "", []

        def hear(samples, _rate):
            self.asked.append(samples.size / SAMPLE_RATE)
            return [(sound, i * 0.1, i * 0.1 + 0.1) for i, sound in enumerate(self.heard)]

        self.live = LiveSessions(hear, lambda surah, ayah: WORDS, lambda: self.now)

    def test_answers_name_the_rule_and_word_and_nothing_heard(self):
        self.heard = "ءِننَكَءَںں"
        answer = self.live.add("turn-0001", 5, 109, SECOND, False)
        self.assertIn({"rule": "ghunnah", "word": 1, "right": False}, answer["answers"])
        self.assertEqual(answer["totalWords"], 2)
        self.assertFalse(set(self.heard) & set(str(answer)))

    def test_only_the_last_eight_seconds_are_kept(self):
        for _ in range(12):
            answer = self.live.add("turn-0001", 5, 109, SECOND, False)
        self.assertEqual(max(self.asked), 8)
        self.assertEqual(answer["heardMs"], 12_000)

    def test_a_turn_is_dropped_when_it_ends_or_falls_silent(self):
        self.live.add("turn-0001", 5, 109, SECOND, True)
        self.assertEqual(len(self.live._turns), 0)
        self.live.add("turn-0002", 5, 109, SECOND, False)
        self.now = FORGET_AFTER_SECONDS + 1
        self.live.add("turn-0003", 5, 109, SECOND, False)
        self.assertEqual(list(self.live._turns), ["turn-0003"])

    def test_a_turn_whose_phone_is_lost_is_dropped_without_anyone_else_asking(self):
        with patch("live_sessions.FORGET_AFTER_SECONDS", 0.1):
            live = LiveSessions(lambda _samples, _rate: [], lambda surah, ayah: WORDS)
            live.add("turn-0001", 5, 109, SECOND, False)
            live.add("turn-0002", 5, 109, SECOND, False)
            self.assertEqual(len(live._turns), 2)
            until = time.monotonic() + 5
            while live._turns and time.monotonic() < until:
                time.sleep(0.02)
            self.assertEqual(len(live._turns), 0)

    def test_a_turn_is_dropped_even_when_the_model_fails_on_its_last_sound(self):
        def broken(_samples, _rate):
            raise RuntimeError
        live = LiveSessions(broken, lambda surah, ayah: WORDS)
        with self.assertRaises(RuntimeError):
            live.add("turn-0001", 5, 109, SECOND, True)
        self.assertEqual(len(live._turns), 0)

    def test_a_withdrawn_turn_is_dropped_without_being_listened_to_again(self):
        self.live.add("turn-0001", 5, 109, SECOND, False)
        self.live.add("turn-0002", 5, 109, SECOND, False)
        listened = len(self.asked)
        self.live.drop("turn-0001")
        self.live.drop("turn-never-seen")
        self.assertEqual(len(self.asked), listened)
        self.assertEqual(list(self.live._turns), ["turn-0002"])

    def test_one_reciter_too_many_is_refused_and_the_rest_carry_on(self):
        for turn in range(MAX_TURNS):
            self.live.add(f"turn-000{turn}", 5, 109, SECOND, False)
        with self.assertRaises(Busy):
            self.live.add("turn-0009", 5, 109, SECOND, False)
        self.live.add("turn-0000", 5, 109, SECOND, False)


if __name__ == "__main__":
    unittest.main()
