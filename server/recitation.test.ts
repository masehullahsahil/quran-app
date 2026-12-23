import { describe, expect, it } from "vitest";
import {
  assessRecitationTranscript,
  hasArabicScript,
  normaliseArabicToken,
} from "./recitation";

describe("normaliseArabicToken", () => {
  it.each([
    ["ٱلْحَمْدُ", "الحمد"],
    ["إِيَّاكَ", "اياك"],
    ["آمَنَ", "امن"],
    ["هُدَى", "هدي"],
    ["الـحمد،", "الحمد"],
    ["\u200fالْحَمْدُ", "الحمد"],
    ["كِتَـٰبٌ", "كتاب"],
    ["كیف", "كيف"],
    ["گتاب", "كتاب"],
  ])("normalises supported Arabic variants in %s", (variant, plain) => {
    expect(normaliseArabicToken(variant)).toBe(normaliseArabicToken(plain));
  });
});

describe("hasArabicScript", () => {
  it("distinguishes Arabic transcript text from an unusable English translation", () => {
    expect(hasArabicScript("بِسْمِ اللَّهِ")).toBe(true);
    expect(hasArabicScript("ﭐللّٰه")).toBe(true);
    expect(hasArabicScript("In the name of Allah")).toBe(false);
    expect(hasArabicScript("")).toBe(false);
  });
});

describe("assessRecitationTranscript", () => {
  const expected = "الْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ";

  it("marks a perfect recitation as fully matched", () => {
    const result = assessRecitationTranscript(
      expected,
      "الحمد لله رب العالمين"
    );

    expect(result.expectedWords).toEqual([
      {
        expected: "الْحَمْدُ",
        heard: "الحمد",
        status: "matched",
        wordIndex: 1,
      },
      { expected: "لِلَّهِ", heard: "لله", status: "matched", wordIndex: 2 },
      { expected: "رَبِّ", heard: "رب", status: "matched", wordIndex: 3 },
      {
        expected: "الْعَالَمِينَ",
        heard: "العالمين",
        status: "matched",
        wordIndex: 4,
      },
    ]);
    expect(result).toMatchObject({
      matchedCount: 4,
      totalWords: 4,
      score: 100,
    });
    expect(result.corrections).toHaveLength(0);
  });

  it("marks one omission at its 1-based Quran word position", () => {
    const result = assessRecitationTranscript(expected, "الحمد لله العالمين");

    expect(
      result.expectedWords.map(({ status, wordIndex }) => ({
        status,
        wordIndex,
      }))
    ).toEqual([
      { status: "matched", wordIndex: 1 },
      { status: "matched", wordIndex: 2 },
      { status: "missing", wordIndex: 3 },
      { status: "matched", wordIndex: 4 },
    ]);
    expect(result).toMatchObject({ matchedCount: 3, score: 75 });
    // The next step is a locale key, never English text — the word index
    // travels as a parameter so the server can resolve it per language.
    expect(result.fallbackNextStep).toEqual({
      key: "feedback.nextStepRepeatFromWord",
      params: { word: 3 },
    });
  });

  it("ignores standalone punctuation tokens from speech transcripts", () => {
    const result = assessRecitationTranscript(
      expected,
      "الحمد ، لله رب العالمين ؟"
    );

    expect(result.expectedWords.map(({ status }) => status)).toEqual([
      "matched",
      "matched",
      "matched",
      "matched",
    ]);
    expect(result.extraWords).toHaveLength(0);
  });

  it("aligns two consecutive omissions without cascading reviews", () => {
    const result = assessRecitationTranscript(
      "واحد اثنان ثلاثة أربعة خمسة",
      "واحد أربعة خمسة"
    );

    expect(result.expectedWords.map(({ status }) => status)).toEqual([
      "matched",
      "missing",
      "missing",
      "matched",
      "matched",
    ]);
    expect(result.expectedWords.map(({ wordIndex }) => wordIndex)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(result.extraWords).toHaveLength(0);
    expect(result).toMatchObject({ matchedCount: 3, score: 60 });
  });

  it("keeps one inserted spoken word extra while later expected words align", () => {
    const result = assessRecitationTranscript(
      "واحد اثنان ثلاثة",
      "واحد زائد اثنان ثلاثة"
    );

    expect(
      result.expectedWords.map(({ status, wordIndex }) => ({
        status,
        wordIndex,
      }))
    ).toEqual([
      { status: "matched", wordIndex: 1 },
      { status: "matched", wordIndex: 2 },
      { status: "matched", wordIndex: 3 },
    ]);
    expect(result.extraWords).toEqual([
      { expected: "", heard: "زائد", status: "extra", wordIndex: null },
    ]);
    expect(result).toMatchObject({ matchedCount: 3, score: 100 });
  });

  it("keeps a repeated spoken word extra while later expected words align", () => {
    const result = assessRecitationTranscript(
      "الله رب العالمين",
      "الله الله رب العالمين"
    );

    expect(result.expectedWords.map(({ status }) => status)).toEqual([
      "matched",
      "matched",
      "matched",
    ]);
    expect(result.extraWords).toEqual([
      { expected: "", heard: "الله", status: "extra", wordIndex: null },
    ]);
    expect(result).toMatchObject({ matchedCount: 3, score: 100 });
  });

  it("marks one substitution for review and counts only correct expected words", () => {
    const result = assessRecitationTranscript(
      "الحمد لله رب",
      "الحمد للرحمن رب"
    );

    expect(result.expectedWords).toEqual([
      { expected: "الحمد", heard: "الحمد", status: "matched", wordIndex: 1 },
      { expected: "لله", heard: "للرحمن", status: "review", wordIndex: 2 },
      { expected: "رب", heard: "رب", status: "matched", wordIndex: 3 },
    ]);
    expect(result.extraWords).toHaveLength(0);
    expect(result).toMatchObject({ matchedCount: 2, score: 67 });
  });

  it("realigns later Quran words after an insertion followed by an omission", () => {
    const result = assessRecitationTranscript(
      "واحد اثنان ثلاثة أربعة خمسة",
      "واحد زائد اثنان أربعة خمسة"
    );

    expect(
      result.expectedWords.map(({ status, wordIndex }) => ({
        status,
        wordIndex,
      }))
    ).toEqual([
      { status: "matched", wordIndex: 1 },
      { status: "matched", wordIndex: 2 },
      { status: "missing", wordIndex: 3 },
      { status: "matched", wordIndex: 4 },
      { status: "matched", wordIndex: 5 },
    ]);
    expect(result.extraWords).toEqual([
      { expected: "", heard: "زائد", status: "extra", wordIndex: null },
    ]);
    expect(result).toMatchObject({ matchedCount: 4, score: 80 });
  });

  it("does not cascade after an incorrect word at the beginning", () => {
    const result = assessRecitationTranscript(
      "واحد اثنان ثلاثة أربعة",
      "خطأ اثنان ثلاثة أربعة"
    );

    expect(result.expectedWords.map(({ status }) => status)).toEqual([
      "review",
      "matched",
      "matched",
      "matched",
    ]);
    expect(result.expectedWords.map(({ wordIndex }) => wordIndex)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(result).toMatchObject({ matchedCount: 3, score: 75 });
  });

  it("does not cascade after an incorrect word in the middle", () => {
    const result = assessRecitationTranscript(
      "واحد اثنان ثلاثة أربعة",
      "واحد خطأ ثلاثة أربعة"
    );

    expect(result.expectedWords.map(({ status }) => status)).toEqual([
      "matched",
      "review",
      "matched",
      "matched",
    ]);
    expect(result.expectedWords.map(({ wordIndex }) => wordIndex)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(result).toMatchObject({ matchedCount: 3, score: 75 });
  });

  it("matches supported Arabic normalisation variants during alignment", () => {
    const result = assessRecitationTranscript(
      "ٱلْحَمْدُ إِيَّاكَ هُدَى",
      "الحمد اياك هدي"
    );

    expect(result.expectedWords.map(({ status }) => status)).toEqual([
      "matched",
      "matched",
      "matched",
    ]);
    expect(result).toMatchObject({ matchedCount: 3, score: 100 });
  });

  it("marks every expected word missing for an empty transcript", () => {
    const result = assessRecitationTranscript("واحد اثنان ثلاثة", "   ");

    expect(
      result.expectedWords.map(({ status, heard, wordIndex }) => ({
        status,
        heard,
        wordIndex,
      }))
    ).toEqual([
      { status: "missing", heard: null, wordIndex: 1 },
      { status: "missing", heard: null, wordIndex: 2 },
      { status: "missing", heard: null, wordIndex: 3 },
    ]);
    expect(result.extraWords).toHaveLength(0);
    expect(result).toMatchObject({ matchedCount: 0, totalWords: 3, score: 0 });
  });

  it("makes only textual alignment claims, not recitation-quality claims", () => {
    const result = assessRecitationTranscript(expected, "خطأ لله رب العالمين");
    const output = JSON.stringify(result).toLowerCase();

    expect(output).not.toMatch(
      /tajweed|tajwid|makhraj|makharij|pronunciation|pitch|rhythm|vowel[ -]?length/
    );
    expect(result.expectedWords[0]).toMatchObject({
      status: "review",
      wordIndex: 1,
    });
  });
});

describe("an ayah number the transcriber joined to a word", () => {
  const AYAH = "إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ";
  const statuses = (transcript: string) => assessRecitationTranscript(AYAH, transcript).expectedWords.map((word) => word.status);

  it.each(["8-إياك نعبد وإياك نستعين", "٥-إياك نعبد وإياك نستعين", "5إياك نعبد وإياك نستعين", "إياك نعبد وإياك نستعين5"])(
    "reads the word as it was heard: %s", (transcript) => {
      expect(statuses(transcript)).toEqual(["matched", "matched", "matched", "matched"]);
    });

  it("turns no wrong or missing word into the right one", () => {
    expect(statuses("8-هياك نعبد وإياك نستعين")[0]).toBe("review");
    expect(statuses("8- نعبد وإياك نستعين")[0]).not.toBe("matched");
    expect(statuses("8-إياك نعبد نستعين")[2]).toBe("missing");
    // Letters around a number stay two halves of what was written, not a word.
    expect(statuses("إيا8ك نعبد وإياك نستعين")[0]).toBe("review");
  });
});
