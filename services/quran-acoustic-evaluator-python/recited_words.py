"""How each word of an ayah sounds when recited correctly, in Muaalem's spelling."""
from __future__ import annotations

from functools import lru_cache

SPACE = " "


@lru_cache(maxsize=512)
def recited_words(surah: int, ayah: int) -> tuple[str, ...]:
    """One string for each written word. A sound two words share belongs to the word it is written in.

    Hafs, with the long madds at four counts. A longer one is still right: the
    judge only asks whether it was held.
    """
    from quran_transcript import Aya, MoshafAttributes, quran_phonetizer

    try:
        text = Aya(surah, ayah).get().uthmani
    except AssertionError as error:
        raise LookupError(f"no ayah {surah}:{ayah}") from error
    recited = quran_phonetizer(
        text,
        MoshafAttributes(
            rewaya="hafs",
            madd_monfasel_len=4,
            madd_mottasel_len=4,
            madd_mottasel_waqf=4,
            madd_aared_len=2,
        ),
        sura_idx=surah,
    )
    words = [""]
    for letter, sounds in zip(text, recited.mappings, strict=True):
        if letter == SPACE:
            words.append("")
        elif sounds is not None:
            words[-1] += recited.phonemes[sounds.pos[0]:sounds.pos[1]].replace(SPACE, "")
    return tuple(words)
