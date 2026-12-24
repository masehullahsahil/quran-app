"""Judges each word of an ayah while it is still being recited. Staff only.

Works on Muaalem's sound spelling, where length is written by repeating: four ن
is a full ghunnah, ں is a hidden noon (ikhfa), ۾ a hidden meem, ڇ is qalqalah,
and four or more of a long vowel is a long madd. `written` is the ayah said
correctly, one string for each word.

What comes out is what the model claims, not what is true. It misses mistakes
and must never reach a learner. See docs/rule-evidence.md.
"""
from __future__ import annotations

import re

Sound = tuple[str, float, float]

VOWELS = "[َُِ]"
LONG = "اۥۦ"
MARKS = "[َُِاۥۦڇ]"
FULL_GHUNNAH = 4
LONG_MADD = 4


def letters(word: str) -> str:
    """The consonants alone, so length and vowels do not count as a letter swap."""
    word = re.sub(MARKS, "", word).replace("ں", "ن").replace("۾", "م")
    return re.sub(r"(.)\1+", r"\1", word)


def word_facts(said: str, written: str, following: str = "") -> list[tuple[str, bool | None]]:
    """Each rule in one word as (rule, right?). None means it cannot be said."""
    out: list[tuple[str, bool | None]] = []
    heard, meant = letters(said), letters(written)
    same = heard == meant
    # One letter for another is a swap. Anything more is more likely misheard, or a different word.
    swapped = len(heard) == len(meant) and sum(a != b for a, b in zip(heard, meant)) == 1
    out.append(("makhraj", True if same else False if swapped else None))
    spoken, due = re.findall(VOWELS, said), re.findall(VOWELS, written)
    # Stopping on a word drops its last vowel, and a stop cannot be told from a slip here.
    stopped = spoken == due[:-1] and re.search(VOWELS + "$", written)
    out.append(("vowels", (spoken == due or (None if stopped else False)) if same else None))
    doubled = set(re.findall(rf"([^{LONG}ں۾])\1", written))
    if doubled:
        out.append(("shaddah", all(letter * 2 in said for letter in doubled)))
    held = {letter for letter in "نم" if letter * FULL_GHUNNAH in written}
    if held:
        out.append(("ghunnah", all(letter * FULL_GHUNNAH in said for letter in held)))
    for hidden, clear in (("ں", "ن"), ("۾", "م")):
        if hidden * 3 not in written:
            continue
        rule = "ikhfa" if hidden == "ں" else "ikhfa of meem"
        if hidden not in said:
            out.append((f"{rule}, held but clear" if clear * 3 in said else rule, False))
        else:
            out.append((rule, True if hidden * 3 in said else None))
    if "ڇ" in written:
        out.append(("qalqalah", said.count("ڇ") >= written.count("ڇ")))
    for letter in LONG:
        for match in re.finditer(letter + "{%d,}" % LONG_MADD, written):
            # Held into the next word's hamza: some ways of reciting Hafs keep it short.
            optional = match.end() == len(written) and following.startswith("ء")
            out.append(("madd, before a hamza" if optional else "madd", letter * LONG_MADD in said))
    return out


def follow(sounds: list[Sound], written: list[str], first: int = 0, skippable: int = 0) -> tuple[list[list[Sound]], float]:
    """Gives each sound to the word it was meant for, and how badly they fit (0 is perfect).

    The reciter may not have finished, so the words may run out before the ayah
    does. It may also begin part way through, at `first` or up to `skippable`
    words after it.
    """
    target = [(sound, index) for index in range(first, len(written)) for sound in written[index]]
    free = sum(len(word) for word in written[first:first + skippable])
    row = [max(0.0, j - free) for j in range(len(target) + 1)]
    rows = [row]
    for heard, _, _ in sounds:
        above, row = row, [row[0] + 1.0]
        for j, (sound, _) in enumerate(target, 1):
            row.append(min(above[j - 1] + (heard != sound) * 1.5, above[j] + 1, row[j - 1] + 1))
        rows.append(row)
    words: list[list[Sound]] = [[] for _ in written]
    i, j = len(sounds), min(range(len(target) + 1), key=lambda at: (row[at], at))
    fit = row[j] / max(1, len(sounds))
    while i:
        if j and rows[i][j] == rows[i - 1][j - 1] + (sounds[i - 1][0] != target[j - 1][0]) * 1.5:
            i, j = i - 1, j - 1
            words[target[j][1]].insert(0, sounds[i])
        elif rows[i][j] == rows[i - 1][j] + 1:
            i -= 1
            words[target[max(0, j - 1)][1]].insert(0, sounds[i])
        else:
            j -= 1
    return words, fit


class LiveJudge:
    """Told what has been heard so far, again and again. Answers once for each word, and never takes it back."""

    def __init__(self, written: list[str], settle: int = 2, from_word: int = 0, worst_fit: float = 0.5) -> None:
        self.written = written
        # A word is judged once this many sounds have followed it, since its last sound may still be growing.
        self.settle = settle
        # Where the lesson has got to. The reciter may start there or go back to the beginning.
        self.from_word = from_word
        self.worst_fit = worst_fit
        self.judged: set[int] = set()
        self.words: list[list[Sound]] = [[] for _ in written]

    def look(self, sounds: list[Sound], since: float = 0.0, ended: bool = False) -> list[tuple[str, int, bool | None]]:
        """`sounds` heard from `since` until now. Returns (rule, word from 0, right?) for words just settled."""
        cut = since > 0
        first, skippable = 0, self.from_word
        if cut:
            skippable = 2
            first = max((index for index, word in enumerate(self.words) if word and word[0][1] <= since), default=0)
        words, fit = follow(sounds, self.written, first, skippable)
        if not sounds or fit > self.worst_fit:
            return []
        for index, word in enumerate(words):
            if word:
                self.words[index] = word
        out = []
        for index, word in enumerate(words):
            after = sum(len(later) for later in words[index + 1:])
            if index in self.judged or not word or (cut and word[0][1] - since < 0.1) or not (ended or after >= self.settle):
                continue
            self.judged.add(index)
            said = "".join(sound for sound, _, _ in word)
            following = self.written[index + 1] if index + 1 < len(self.written) else ""
            out.extend((rule, index, ok) for rule, ok in word_facts(said, self.written[index], following))
        return out
