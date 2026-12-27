import { describe, expect, it } from "vitest";
import { evaluateFocusedWordTranscript } from "./focusedWordEvaluation";
import { createLiveQuranTracker, updateLiveQuranTracker } from "./liveRecitationTracker";
import { assessRecitationTranscript, isSameArabicWord } from "./recitation";
import { createVerseFollowingPosition, followRecitation } from "@shared/verseFollowing";

describe("Uthmani and standard spellings of the same word", () => {
  it.each([
    ["ذَٰلِكَ", "ذلك"],
    ["وَكَذَٰلِكَ", "وكذلك"],
    ["عَلَىٰ", "على"],
    ["حَتَّىٰٓ", "حتى"],
    ["هَـٰذَا", "هذا"],
    ["هَـٰٓؤُلَآءِ", "هؤلاء"],
    ["أُو۟لَـٰٓئِكَ", "أولئك"],
    ["وَلَـٰكِن", "ولكن"],
    ["ٱلصَّلَوٰةَ", "الصلاة"],
    ["ٱلزَّكَوٰةَ", "الزكاة"],
    ["ٱلتَّوْرَىٰةِ", "التوراة"],
    ["إِلَـٰهِ", "إله"],
    ["ٱلرَّحْمَـٰنِ", "الرحمن"],
    ["كِتَـٰبٌ", "كتاب"],
    ["ءَامَنُوا۟", "آمنوا"],
    ["ٱلْقُرْءَانَ", "القرآن"],
    ["شَيْـًٔا", "شيئا"],
    ["يَسْـَٔلُونَكَ", "يسألونك"],
    ["يَسْتَهْزِءُونَ", "يستهزئون"],
    ["إِسْرَٰٓءِيلَ", "إسرائيل"],
    ["ٱلَّيْلِ", "الليل"],
    ["دَاوُۥدَ", "داوود"],
    ["ٱلنَّبِيِّـۧنَ", "النبيين"],
    ["يَتْلُوا۟", "يتلو"],
    ["لِّيَرْبُوَا۟", "ليربو"],
    ["جَزَٰٓؤُا۟", "جزاء"],
    ["يَـٰٓأَيُّهَا", "يا أيها"],
    ["وَيَـٰقَوْمِ", "ويا قوم"],
    ["وَيَـٰقَوْمِ", "وياقوم"],
    ["هَـٰٓأَنتُمْ", "ها أنتم"],
    ["ٱلَّـٰتِى", "اللاتي"],
    ["وَٱلَّـٰتِى", "واللاتي"],
    ["ٱلرِّبَوٰا۟", "الربا"],
    ["نَبَؤُا۟", "نبأ"],
    ["ٱمْرُؤٌا۟", "امرؤ"],
    // The same marks in the encoding that writes the silent circle as a sukun.
    ["ءَامَنُوا\u0652", "آمنوا"],
    ["يَتْلُوا\u0652", "يتلو"],
    // A seatless hamza below its tatweel is a letter, like one above it.
    ["شَيْـ\u0655\u064Bا", "شيئا"],
  ])("%s is %s", (uthmani, standard) => {
    expect(isSameArabicWord(uthmani, standard)).toBe(true);
  });

  it.each([
    // A recited long alif is a letter, not a spelling choice.
    ["كِتَـٰبٌ", "كتب"],
    ["مَـٰلِكِ", "ملك"],
    ["ٱلْعَـٰلَمِينَ", "العلمين"],
    // Near neighbours of the words above.
    ["ذَٰلِكَ", "تلك"],
    ["هَـٰذَا", "هذه"],
    ["هَـٰذَا", "ذا"],
    ["عَلَىٰ", "إلى"],
    ["عَلَىٰ", "عن"],
    ["ٱلصَّلَوٰةَ", "الصلوات"],
    ["ٱلصَّلَوٰةَ", "الزكاة"],
    ["إِلَـٰهَ", "الله"],
    ["إِلَـٰهَ", "إلا"],
    // The singular relative is not the dual, and the plural is not the singular.
    ["ٱلَّذِينَ", "اللذين"],
    ["ٱلَّـٰتِى", "التي"],
    // One lam makes it "and the coming".
    ["وَٱلَّـٰتِى", "والاتي"],
    ["ٱلَّـٰتِى", "الاتي"],
    ["ٱللَّهِ", "اله"],
    // A final hamza is written once: not with the silent alif as well.
    ["جَزَٰٓؤُا۟", "جزاءا"],
    ["نَبَؤُا۟", "نباا"],
    ["ٱلرِّبَوٰا۟", "الرباا"],
    // Only a question hamza, which has a fatha, lets the next one be an alif.
    ["أُءُلْقِىَ", "أألقي"],
    // Letters marked silent that standard spelling keeps, because the word
    // without them is another word.
    ["أُو۟لِى", "إلي"],
    ["ٱدْعُوا۟", "أدعو"],
    ["وَلَّوْا۟", "ولو"],
    // The question hamza is recited.
    ["ءَا۬عْجَمِىٌّ", "أعجمي"],
    // Letters that merely split into two other words are not a detached يا.
    ["أَلِيمًا", "إلي ما"],
    ["ٱلْأَمْنُ", "ألا من"],
    ["يَـٰٓأَيُّهَا", "أيها"],
    ["يَـٰٓأَيُّهَا", "ما أيها"],
  ])("%s is not %s", (uthmani, other) => {
    expect(isSameArabicWord(uthmani, other)).toBe(false);
  });

  it("still equals itself when both are in the Uthmani script", () => {
    expect(isSameArabicWord("وَٱلَّـٰتِى", "وَٱلَّـٰتِى")).toBe(true);
  });

  // Latitude, not equivalence: standard spelling is يكونوا. The alif is never
  // recited, so its absence says nothing about the learner.
  it("tolerates a missing silent alif after a plural waw, and nothing more", () => {
    expect(isSameArabicWord("يَكُونُوا۟", "يكونوا")).toBe(true);
    expect(isSameArabicWord("يَكُونُوا۟", "يكونو")).toBe(true);
    expect(isSameArabicWord("يَكُونُوا۟", "يكون")).toBe(false);
    expect(isSameArabicWord("ٱدْعُوا۟", "ادعو")).toBe(false);
  });

  it("does not see a mistake in a short vowel alone (unchanged textual limit)", () => {
    expect(isSameArabicWord("أَنْعَمْتَ", "أَنْعَمْتُ")).toBe(true);
  });
});

describe("the aligner with Uthmani text", () => {
  // Al-Baqarah 2:3
  const BAQARAH_3 = "ٱلَّذِينَ يُؤْمِنُونَ بِٱلْغَيْبِ وَيُقِيمُونَ ٱلصَّلَوٰةَ وَمِمَّا رَزَقْنَـٰهُمْ يُنفِقُونَ";
  const statuses = (transcript: string) =>
    assessRecitationTranscript(BAQARAH_3, transcript).expectedWords.map((word) => word.status);

  it("matches a correct recitation written in standard spelling", () => {
    const result = assessRecitationTranscript(BAQARAH_3, "الذين يؤمنون بالغيب ويقيمون الصلاة ومما رزقناهم ينفقون");
    expect(result).toMatchObject({ score: 100, corrections: [] });
  });

  it("still reports a wrong word and a skipped word at a respelled position", () => {
    expect(statuses("الذين يؤمنون بالغيب ويقيمون الزكاة ومما رزقناهم ينفقون")[4]).toBe("review");
    expect(statuses("الذين يؤمنون بالغيب ويقيمون ومما رزقناهم ينفقون")[4]).toBe("missing");
  });

  it("pairs a detached يا with the one word it belongs to", () => {
    const result = assessRecitationTranscript("قُلْ يَـٰٓأَيُّهَا ٱلْكَـٰفِرُونَ", "قل يا أيها الكافرون");
    expect(result).toMatchObject({ matchedCount: 3, totalWords: 3, extraWords: [] });
    expect(result.expectedWords[1]).toMatchObject({ heard: "يا أيها", status: "matched", wordIndex: 2 });
  });

  it("interrupts live for a real skip and not for a respelled word", () => {
    const hear = (transcript: string) => updateLiveQuranTracker({
      tracker: createLiveQuranTracker(2, 3), expectedArabic: BAQARAH_3, transcript, stability: "final", sequence: 1,
    });
    expect(hear("الذين يؤمنون بالغيب ويقيمون الصلاة ومما رزقناهم ينفقون").omission).toBeNull();
    expect(hear("الذين يؤمنون بالغيب ويقيمون ومما رزقناهم ينفقون").omission).toMatchObject({ targetWordIndex: 5 });
  });

  it("recognises the respelled word when it is practised on its own", () => {
    const target = { surah: 2, ayah: 3, targetWordIndex: 5, expectedArabic: "ٱلصَّلَوٰةَ", canonicalArabic: "ٱلصَّلَوٰةَ" };
    expect(evaluateFocusedWordTranscript(target, "الصلاة").recognition).toBe("recognised");
    expect(evaluateFocusedWordTranscript(target, "الزكاة").recognition).toBe("not-recognised");
    const vocative = { ...target, expectedArabic: "يَـٰٓأَيُّهَا", canonicalArabic: "يَـٰٓأَيُّهَا" };
    expect(evaluateFocusedWordTranscript(vocative, "يا أيها").recognition).toBe("recognised");
  });
});

/* Phone takes, 26 Dec: 2:1 is recited as letter names, came back as ألف لام ميم, and never matched. */
describe("the letters that open some surahs", () => {
  const heard = (expected: string, transcript: string) => assessRecitationTranscript(expected, transcript);
  const OPENINGS: [string, string][] = [
    ["الٓمٓ", "ألف لام ميم"], ["الٓمٓصٓ", "ألف لام ميم صاد"], ["الٓر", "ألف لام را"], ["الٓمٓر", "ألف لام ميم راء"],
    ["كٓهيعٓصٓ", "كاف ها يا عين صاد"], ["طه", "طا ها"], ["طسٓمٓ", "طا سين ميم"], ["طسٓ", "طاء سين"], ["يسٓ", "ياسين"],
    ["صٓ", "صاد"], ["حمٓ", "حا ميم"], ["عٓسٓقٓ", "عين سين قاف"], ["قٓ", "قاف"], ["نٓ", "نون"],
  ];

  it.each(OPENINGS)("hears %s said as its letter names", (opening, names) => {
    expect(heard(opening, names)).toMatchObject({ score: 100, corrections: [] });
    expect(isSameArabicWord(opening, names)).toBe(true);
    const target = { surah: 2, ayah: 1, targetWordIndex: 1, expectedArabic: opening, canonicalArabic: opening };
    expect(evaluateFocusedWordTranscript(target, names).recognition).toBe("recognised");
  });

  it("still takes the written form, and completes 2:1 from either", () => {
    for (const transcript of ["الم", "ألف لام ميم", "الف لام ميم."]) {
      const result = followRecitation({
        position: createVerseFollowingPosition(2, 1), totalAyahs: 286, alignment: heard("الٓمٓ", transcript),
      });
      expect(result.reason, transcript).toBe("ayah_completed");
    }
  });

  it("needs every letter, in order, and no other", () => {
    for (const transcript of ["ألف لام", "ألف ميم لام", "ألف لام را", "لام ميم", "ألف لام نون ميم"]) {
      expect(heard("الٓمٓ", transcript).matchedCount, transcript).toBe(0);
      expect(isSameArabicWord("الٓمٓ", transcript), transcript).toBe(false);
    }
  });

  it("keeps the words after it in their places", () => {
    const result = heard("الٓر تِلْكَ ءَايَـٰتُ ٱلْكِتَـٰبِ ٱلْحَكِيمِ", "ألف لام را تلك آيات الحكيم");
    expect(result.extraWords).toEqual([]);
    expect(result.expectedWords.map((word) => word.status)).toEqual(["matched", "matched", "matched", "missing", "matched"]);
  });

  it("gives letter names to no ordinary word: أَلَمْ is not الٓمٓ", () => {
    expect(heard("أَلَمْ تَرَ", "ألف لام ميم ترى").matchedCount).toBe(0);
    expect(isSameArabicWord("أَلَمْ", "ألف لام ميم")).toBe(false);
    expect(isSameArabicWord("مِن", "ميم نون")).toBe(false);
  });
});
