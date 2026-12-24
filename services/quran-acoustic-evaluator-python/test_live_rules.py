import unittest

from live_rules import LiveJudge, follow, word_facts

AYAH = ["قَاالُۥۥ", "لَاا", "عِلمَ", "لَنَاااا", "ءِننننَكَ", "ءَںںںتَ", "عَللَاامُ", "لغُيُۥۥبڇ"]


def spoken(words, start=0.0, step=0.1):
    return [(sound, start + i * step, start + (i + 1) * step) for i, sound in enumerate("".join(words))]


def wrong(answers):
    return [(rule, word) for rule, word, ok in answers if ok is False]


class WordFactsTest(unittest.TestCase):
    def test_a_correct_word_breaks_nothing(self):
        for index, word in enumerate(AYAH):
            following = AYAH[index + 1] if index + 1 < len(AYAH) else ""
            self.assertNotIn(False, [ok for _, ok in word_facts(word, word, following)])

    def test_each_rule_is_heard_missing(self):
        for said, written, following, rule in (
            ("ءِننَكَ", "ءِننننَكَ", "", "ghunnah"),
            ("ءَنتَ", "ءَںںںتَ", "", "ikhfa"),
            ("ءَننننتَ", "ءَںںںتَ", "", "ikhfa, held but clear"),
            ("لغُيُۥۥب", "لغُيُۥۥبڇ", "", "qalqalah"),
            ("لَنَاا", "لَنَاااا", "ءِننننَكَ", "madd, before a hamza"),
            ("جَااءَ", "جَااااءَ", "", "madd"),
            ("عَلَاامُ", "عَللَاامُ", "", "shaddah"),
            ("عَلمَ", "عِلمَ", "", "vowels"),
            ("كَلبِ", "قَلبِ", "", "makhraj"),
        ):
            self.assertIn((rule, False), word_facts(said, written, following), rule)

    def test_an_unclear_ikhfa_a_stop_or_another_word_is_not_a_mistake(self):
        self.assertIn(("vowels", None), word_facts("عِلم", "عِلمَ"))
        self.assertIn(("ikhfa", None), word_facts("ءَںتَ", "ءَںںںتَ"))
        self.assertIn(("makhraj", None), word_facts("قَلبِ", "عِلمَ"))


class LiveJudgeTest(unittest.TestCase):
    def test_a_word_waits_until_the_next_has_begun_and_is_answered_once(self):
        judge, said = LiveJudge(AYAH, settle=2), [*AYAH[:4], "ءِننَكَ"]
        self.assertNotIn(("ghunnah", 4), wrong(judge.look(spoken(said))))
        self.assertEqual(wrong(judge.look(spoken([*said, "ءَ"]))), [("ghunnah", 4)])
        self.assertEqual(wrong(judge.look(spoken([*said, "ءَںں"]))), [])

    def test_the_last_word_is_judged_when_the_reciter_stops(self):
        judge, said = LiveJudge(AYAH), spoken([*AYAH[:7], "لغُيُۥۥب"])
        self.assertEqual(wrong(judge.look(said)), [])
        self.assertEqual(wrong(judge.look(said, ended=True)), [("qalqalah", 7)])

    def test_a_window_that_starts_part_way_keeps_its_place(self):
        judge, said = LiveJudge(AYAH), spoken(AYAH)
        judge.look(said[:30])
        later = [sound for sound in said if sound[1] >= 2.05]
        self.assertEqual(wrong(judge.look(later, since=2.05, ended=True)), [])
        self.assertEqual(judge.judged, set(range(8)))

    def test_a_lesson_part_way_through_the_ayah_starts_there_or_at_the_beginning(self):
        for said, judged in ((AYAH[4:], set(range(4, 8))), (AYAH, set(range(8)))):
            judge = LiveJudge(AYAH, from_word=4)
            self.assertEqual(wrong(judge.look(spoken(said), ended=True)), [])
            self.assertEqual(judge.judged, judged)

    def test_it_says_nothing_when_the_words_do_not_fit(self):
        self.assertEqual(LiveJudge(AYAH).look(spoken(["زِزِزِزِزِزِزِزِ"]), ended=True), [])

    def test_a_reciter_who_stops_early_is_not_given_later_words(self):
        words, fit = follow(spoken(AYAH[:3]), AYAH)
        self.assertEqual(fit, 0)
        self.assertEqual(["".join(s for s, _, _ in word) for word in words], [*AYAH[:3], "", "", "", "", ""])


if __name__ == "__main__":
    unittest.main()
