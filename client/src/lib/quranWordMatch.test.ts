/** The page and the server must give the same word the same number. */
import { describe, expect, it } from "vitest";
import { tokenizeArabic } from "../../../server/recitation";
import { quranWords } from "./quranWordMatch";

/** 2:2 exactly as Quran.com serves it, with two spaced pause marks. */
const AL_BAQARAH_2 = "ذَٰلِكَ ٱلْكِتَـٰبُ لَا رَيْبَ ۛ فِيهِ ۛ هُدًى لِّلْمُتَّقِينَ";

describe("the words of an ayah", () => {
  it("does not count a pause mark as a word", () => {
    expect(quranWords(AL_BAQARAH_2)).toHaveLength(7);
    expect(quranWords(AL_BAQARAH_2)[4]).toBe("فِيهِ");
  });

  it("numbers them as the server does", () => {
    for (const ayah of [AL_BAQARAH_2, "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ", " قٓ ۚ وَٱلْقُرْءَانِ ٱلْمَجِيدِ ", ""]) {
      expect(quranWords(ayah)).toEqual(tokenizeArabic(ayah));
    }
  });
});
