import { describe, expect, it } from "vitest";
import { assessRecitationTranscript } from "../server/recitation";
import {
  createVerseFollowingPosition,
  followRecitation,
  toVerseFollowingPosition,
  type VerseFollowingPosition,
  type VerseFollowingResult,
} from "./verseFollowing";

// Al-Fatiha, indexed from 0. Real text keeps the tests honest about how the
// aligner behaves on repeated words ("عليهم" appears twice in ayah 7).
const FATIHA = [
  "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ",
  "الْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ",
  "الرَّحْمَٰنِ الرَّحِيمِ",
  "مَالِكِ يَوْمِ الدِّينِ",
  "إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ",
  "اهْدِنَا الصِّرَاطَ الْمُسْتَقِيمَ",
  "صِرَاطَ الَّذِينَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ الْمَغْضُوبِ عَلَيْهِمْ وَلَا الضَّالِّينَ",
];
const TOTAL_AYAHS = FATIHA.length;

/**
 * Runs the tracker exactly the way the server does: the same transcript aligned
 * against the expected ayah and, when they exist, its two neighbours.
 */
function follow(
  position: VerseFollowingPosition,
  transcript: string,
  options: { transcriptUsable?: boolean } = {},
): VerseFollowingResult {
  const ayah = position.currentAyah;
  return followRecitation({
    position,
    totalAyahs: TOTAL_AYAHS,
    alignment: assessRecitationTranscript(FATIHA[ayah - 1], transcript),
    previousAyahAlignment: ayah > 1 ? assessRecitationTranscript(FATIHA[ayah - 2], transcript) : null,
    nextAyahAlignment: ayah < TOTAL_AYAHS ? assessRecitationTranscript(FATIHA[ayah], transcript) : null,
    transcriptUsable: options.transcriptUsable,
  });
}

const at = (ayah: number, patch: Partial<VerseFollowingPosition> = {}): VerseFollowingPosition => ({
  ...createVerseFollowingPosition(1, ayah),
  ...patch,
});

describe("followRecitation — advancing", () => {
  it("advances one ayah after a clean recitation", () => {
    const result = follow(at(2), "الحمد لله رب العالمين");

    expect(result).toMatchObject({
      currentSurah: 1,
      currentAyah: 3,
      expectedWordIndex: 1,
      lastCompletedAyah: 2,
      state: "following",
      evidence: "strong",
      shouldAdvance: true,
      nextAyah: 4,
      reason: "ayah_completed",
      attemptsOnCurrentAyah: 0,
    });
    expect(result.correctionFocus).toBeNull();
  });

  it("advances exactly one ayah at a time across consecutive attempts", () => {
    const first = follow(at(1), "بسم الله الرحمن الرحيم");
    expect(first.currentAyah).toBe(2);

    const second = follow(toVerseFollowingPosition(first), "الحمد لله رب العالمين");
    expect(second.currentAyah).toBe(3);
    expect(second.lastCompletedAyah).toBe(2);
  });

  it("does not advance when one word is omitted and the rest of the ayah continues", () => {
    const result = follow(at(7), "صراط الذين أنعمت عليهم المغضوب عليهم ولا الضالين");

    expect(result.shouldAdvance).toBe(false); // ayah 7 is the last ayah
    expect(result).toMatchObject({
      currentAyah: 7,
      state: "correcting",
      reason: "mistake_to_correct",
      lastCompletedAyah: null,
    });
    expect(result.correctionFocus).toMatchObject({ wordIndex: 5, kind: "missing" });
  });

  it("advances when a word is repeated during the recitation", () => {
    const result = follow(at(2), "الحمد لله لله رب العالمين");

    expect(result).toMatchObject({ currentAyah: 3, shouldAdvance: true, evidence: "strong" });
  });

  it("advances after the learner restarts and then completes the ayah", () => {
    const result = follow(at(5), "إياك نعبد إياك نعبد وإياك نستعين");

    expect(result).toMatchObject({ currentAyah: 6, shouldAdvance: true, lastCompletedAyah: 5 });
  });

  it("reports completion rather than advancing past the final ayah", () => {
    const result = follow(at(7), "صراط الذين أنعمت عليهم غير المغضوب عليهم ولا الضالين");

    expect(result).toMatchObject({
      currentAyah: 7,
      state: "completed",
      shouldAdvance: false,
      nextAyah: null,
      lastCompletedAyah: 7,
      reason: "surah_completed",
      evidence: "strong",
    });
  });
});

describe("followRecitation — staying on the ayah", () => {
  it("keeps a partial recitation on the same ayah and moves the expected word", () => {
    const result = follow(at(7), "صراط الذين أنعمت عليهم");

    expect(result).toMatchObject({
      currentAyah: 7,
      expectedWordIndex: 5,
      state: "following",
      evidence: "partial",
      shouldAdvance: false,
      reason: "partial_progress",
      lastCompletedAyah: null,
      attemptsOnCurrentAyah: 1,
    });
    expect(result.correctionFocus).toMatchObject({ wordIndex: 5, kind: "missing" });
  });

  it("marks a mistake the learner recited past as a correction, then advances once it is fixed", () => {
    const mistake = follow(at(7), "صراط الذي أنعمت عليهم");

    expect(mistake).toMatchObject({
      currentAyah: 7,
      state: "correcting",
      shouldAdvance: false,
      reason: "mistake_to_correct",
      expectedWordIndex: 2,
    });
    expect(mistake.correctionFocus).toMatchObject({ wordIndex: 2, kind: "review" });

    const recovered = follow(
      toVerseFollowingPosition(mistake),
      "صراط الذين أنعمت عليهم غير المغضوب عليهم ولا الضالين",
    );
    expect(recovered).toMatchObject({ state: "completed", lastCompletedAyah: 7, evidence: "strong" });
  });

  it("does not advance when a real skipped-word pattern continues past the omission", () => {
    const result = follow(at(2), "الحمد لله العالمين");

    expect(result).toMatchObject({
      currentAyah: 2,
      expectedWordIndex: 3,
      state: "correcting",
      shouldAdvance: false,
      reason: "mistake_to_correct",
    });
    expect(result.correctionFocus).toMatchObject({ wordIndex: 3, kind: "missing" });
  });

  it("continues from the expected word when the learner resumes mid-ayah", () => {
    const stopped = follow(at(7), "صراط الذين أنعمت عليهم");
    expect(stopped.expectedWordIndex).toBe(5);

    const resumed = follow(toVerseFollowingPosition(stopped), "غير المغضوب عليهم ولا الضالين");

    expect(resumed).toMatchObject({ state: "completed", lastCompletedAyah: 7, evidence: "strong" });
  });

  it("does not advance when a restart leaves the ayah unfinished", () => {
    const result = follow(at(7), "صراط الذين صراط الذين أنعمت");

    expect(result.shouldAdvance).toBe(false);
    expect(result.currentAyah).toBe(7);
    // The aligner minimises edits, so the restarted words are charged as
    // substitutions on words 3+ rather than as extras. That reads as less
    // progress than the learner made, which is the safe direction: the tracker
    // asks for word 3 again instead of skipping ahead.
    expect(result.expectedWordIndex).toBe(3);
  });
});

describe("followRecitation — neighbouring ayahs", () => {
  it("stays put and asks for a retry when the previous ayah was repeated", () => {
    const result = follow(at(4), "الرحمن الرحيم");

    expect(result).toMatchObject({
      currentAyah: 4,
      expectedWordIndex: 1,
      state: "correcting",
      evidence: "weak",
      shouldAdvance: false,
      reason: "previous_ayah_repeated",
      lastCompletedAyah: null,
    });
  });

  it("stays put when the learner begins the next ayah early", () => {
    const result = follow(at(3), "مالك يوم الدين");

    expect(result).toMatchObject({
      currentAyah: 3,
      state: "correcting",
      shouldAdvance: false,
      reason: "next_ayah_started_early",
    });
  });

  it("does not advance on one isolated word belonging to the next ayah", () => {
    const result = follow(at(2), "الحمد لله الرحمن");

    expect(result).toMatchObject({
      currentAyah: 2,
      expectedWordIndex: 3,
      shouldAdvance: false,
      reason: "partial_progress",
    });
  });
});

describe("followRecitation — unusable evidence", () => {
  it("holds the position for a short transcript", () => {
    const position = at(2, { expectedWordIndex: 3 });
    const result = follow(position, "لله");

    expect(result).toMatchObject({
      currentAyah: 2,
      expectedWordIndex: 3,
      state: "uncertain",
      evidence: "weak",
      shouldAdvance: false,
      reason: "too_little_evidence",
    });
  });

  it("holds the position for words that belong to no nearby ayah", () => {
    const result = follow(at(2), "واحد اثنان ثلاثة");

    expect(result).toMatchObject({
      currentAyah: 2,
      expectedWordIndex: 1,
      state: "uncertain",
      shouldAdvance: false,
      reason: "too_little_evidence",
    });
  });

  it("does not advance on a noisy transcript even when every expected word appears", () => {
    const result = follow(at(3), "الرحمن الرحيم واحد اثنان ثلاثة أربعة");

    expect(result).toMatchObject({
      currentAyah: 3,
      state: "uncertain",
      shouldAdvance: false,
      reason: "noisy_transcript",
      lastCompletedAyah: null,
    });
  });

  it("holds the position for an empty transcript", () => {
    const result = follow(at(2, { expectedWordIndex: 2 }), "   ");

    expect(result).toMatchObject({
      currentAyah: 2,
      expectedWordIndex: 2,
      state: "uncertain",
      evidence: "none",
      shouldAdvance: false,
      reason: "no_transcript",
    });
  });

  it("holds the position when transcription itself was unusable", () => {
    const result = follow(at(5, { expectedWordIndex: 3, lastCompletedAyah: 4 }), "إياك نعبد وإياك نستعين", {
      transcriptUsable: false,
    });

    expect(result).toMatchObject({
      currentAyah: 5,
      expectedWordIndex: 3,
      lastCompletedAyah: 4,
      state: "uncertain",
      evidence: "none",
      shouldAdvance: false,
      reason: "no_transcript",
    });
  });

  it("holds the position when there is no alignment at all", () => {
    const result = followRecitation({
      position: at(3),
      totalAyahs: TOTAL_AYAHS,
      alignment: null,
    });

    expect(result).toMatchObject({ currentAyah: 3, state: "uncertain", reason: "no_transcript" });
  });
});

describe("followRecitation — scope", () => {
  it("makes only position and word-recall claims", () => {
    const output = JSON.stringify(follow(at(6), "اهدنا الصراط")).toLowerCase();

    expect(output).not.toMatch(/tajweed|tajwid|makhraj|makharij|pronunciation|pitch|rhythm|ghunnah|madd|vowel/);
  });

  it("reports a bounded evidence level rather than a fabricated probability", () => {
    const result = follow(at(2), "الحمد لله رب العالمين");

    expect(["none", "weak", "partial", "strong"]).toContain(result.evidence);
    expect(result).not.toHaveProperty("confidence");
  });
});

describe("followRecitation — the full ayah is required after a correction", () => {
  it("a suffix-only attempt does not complete the ayah when the full ayah is owed (T4)", () => {
    // Al-Fatihah 1:2 has four words; the learner missed word 3 (رَبِّ), heard
    // the correction, and was asked for the whole ayah. The engine resets the
    // pointer to word 1, so the attempt is measured against all four words.
    const result = follow(at(2, { expectedWordIndex: 1 }), "رب العالمين");

    expect(result.reason).not.toBe("ayah_completed");
    expect(result.shouldAdvance).toBe(false);
    expect(result.currentAyah).toBe(2);
  });

  it("documents the defect the pointer reset disarms: a stale pointer lets the tail complete the ayah", () => {
    // Before the reset, the pointer still sat on the missed word, so the
    // resume-mid-ayah window measured only the remaining words — and the
    // two-word tail alone passed. This is the hole the reset closes: the
    // window is correct for ordinary mid-ayah splits, but a correction retry
    // must be judged from word 1.
    const result = follow(at(2, { expectedWordIndex: 3 }), "رب العالمين");

    expect(result.reason).toBe("ayah_completed");
    expect(result.shouldAdvance).toBe(true);
  });

  it("a genuinely complete retry still advances with the pointer at word 1", () => {
    const result = follow(at(2, { expectedWordIndex: 1 }), "الحمد لله رب العالمين");

    expect(result.reason).toBe("ayah_completed");
    expect(result.shouldAdvance).toBe(true);
  });
});

describe("the opening word is never accused of being missed", () => {
  // Regression tests for the Wave 0 live rehearsal on al-Fatiha 1:4. The user
  // recited the ayah correctly; Whisper rendered the dagger-alif word مَـٰلِكِ
  // as "ملك". The alignment marks word 1 "review", the learner recited past
  // it, and the old tracker turned that into a definite "you missed one word"
  // correction naming word 1. A clipped microphone start or ASR spelling
  // instability at the ayah opening is more likely than proof the learner
  // skipped the first word, so the tracker must fail closed instead — the
  // same rule the incremental live tracker already applies when it refuses
  // to name word 1 as an omission candidate.
  const UTHMANI_1_4 = "مَـٰلِكِ يَوْمِ ٱلدِّينِ";

  function followUthmani(transcript: string): VerseFollowingResult {
    return followRecitation({
      position: at(4),
      totalAyahs: TOTAL_AYAHS,
      alignment: assessRecitationTranscript(UTHMANI_1_4, transcript),
      transcriptUsable: true,
    });
  }

  it("fails closed when the opening word is heard differently but the ayah continues", () => {
    const result = followUthmani("ملك يوم الدين");

    expect(result.reason).not.toBe("mistake_to_correct");
    expect(result.correctionFocus).toBeNull();
    expect(result).toMatchObject({ state: "uncertain", shouldAdvance: false });
  });

  it("fails closed when the opening word is not heard at all (clipped mic start)", () => {
    const result = followUthmani("يوم الدين");

    expect(result.reason).not.toBe("mistake_to_correct");
    expect(result.correctionFocus).toBeNull();
    expect(result).toMatchObject({ state: "uncertain", shouldAdvance: false });
  });

  it("still corrects a genuine omission later in the ayah", () => {
    const result = follow(at(2), "الحمد لله العالمين");

    expect(result).toMatchObject({ state: "correcting", reason: "mistake_to_correct" });
    expect(result.correctionFocus).toMatchObject({ wordIndex: 3, kind: "missing" });
  });
});

describe("followRecitation — the final word is required", () => {
  const IKHLAS_4 = "وَلَمْ يَكُن لَّهُۥ كُفُوًا أَحَدٌۢ";
  const followIkhlas = (transcript: string) => followRecitation({
    position: createVerseFollowingPosition(112, 4),
    totalAyahs: 4,
    alignment: assessRecitationTranscript(IKHLAS_4, transcript),
  });

  it.each([
    ["1:2 missing العالمين", () => follow(at(2), "الحمد لله رب"), 4, "missing"],
    ["1:2 ending on a different word", () => follow(at(2), "الحمد لله رب الناس"), 4, "review"],
    ["1:7 missing الضالين", () => follow(at(7), "صراط الذين أنعمت عليهم غير المغضوب عليهم ولا"), 9, "missing"],
    ["112:4 ending on a different word", () => followIkhlas("ولم يكن له كفوا الصمد"), 5, "review"],
  ] as const)("holds the ayah: %s", (_name, attempt, wordIndex, kind) => {
    const result = attempt();
    expect(result).toMatchObject({
      shouldAdvance: false,
      lastCompletedAyah: null,
      reason: "partial_progress",
      expectedWordIndex: wordIndex,
      correctionFocus: { wordIndex, kind },
    });
  });

  it("holds when a resumed attempt also stops before the final word", () => {
    const result = follow(at(7, { expectedWordIndex: 5 }), "غير المغضوب عليهم ولا");
    expect(result).toMatchObject({ shouldAdvance: false, lastCompletedAyah: null, expectedWordIndex: 9 });
  });

  it("completes the ayah once the whole of it is recited after a held attempt", () => {
    const held = follow(at(2), "الحمد لله رب");
    expect(follow(toVerseFollowingPosition(held), "الحمد لله رب العالمين")).toMatchObject({
      reason: "ayah_completed", currentAyah: 3,
    });
  });

  it("still completes correct recitations", () => {
    expect(follow(at(2), "الحمد لله رب العالمين").reason).toBe("ayah_completed");
    expect(follow(at(7), "صراط الذين أنعمت عليهم غير المغضوب عليهم ولا الضالين").reason).toBe("surah_completed");
    expect(followIkhlas("ولم يكن له كفوا أحد").reason).toBe("surah_completed");
  });

  it("still catches an omission in the middle of the ayah", () => {
    expect(follow(at(7), "صراط الذين عليهم غير المغضوب عليهم ولا الضالين")).toMatchObject({
      reason: "mistake_to_correct", correctionFocus: { wordIndex: 3, kind: "missing" },
    });
  });
});

describe("followRecitation — finishing from the held final word", () => {
  const held = (ayah: number, transcript: string) => toVerseFollowingPosition(follow(at(ayah), transcript));
  const heldAt4 = () => held(2, "الحمد لله رب");
  const heldAt9 = () => held(7, "صراط الذين أنعمت عليهم غير المغضوب عليهم ولا");

  it("is held on the final word first", () => {
    expect(heldAt4().expectedWordIndex).toBe(4);
    expect(heldAt9().expectedWordIndex).toBe(9);
  });

  it.each(["العالمين", "رب العالمين", "لله رب العالمين", "العالمين العالمين", "رب العالمين رب العالمين"])(
    "completes 1:2 with %s", (transcript) => {
      expect(follow(heldAt4(), transcript)).toMatchObject({
        reason: "ayah_completed", currentAyah: 3, expectedWordIndex: 1, lastCompletedAyah: 2,
      });
    });

  // عليهم also occurs earlier in 1:7, where the aligner credits it.
  it.each(["الضالين", "ولا الضالين", "عليهم ولا الضالين"])("completes 1:7 with %s", (transcript) => {
    expect(follow(heldAt9(), transcript)).toMatchObject({ reason: "surah_completed", lastCompletedAyah: 7 });
  });

  it.each([
    ["the wrong final word", 2, "رب الناس"],
    ["only a wrong word", 2, "الناس"],
    ["the word before again", 2, "رب"],
    ["a skipped word before the final one", 2, "لله العالمين"],
    ["another word before the final one", 2, "الناس العالمين"],
    ["the previous ayah", 2, "بسم الله الرحمن الرحيم"],
    ["a skip inside the ending", 7, "عليهم الضالين"],
    ["the ending without its final word", 7, "عليهم ولا"],
  ])("holds the place after %s", (_name, ayah, transcript) => {
    const position = ayah === 2 ? heldAt4() : heldAt9();
    expect(follow(position, transcript)).toMatchObject({
      currentAyah: ayah, shouldAdvance: false, lastCompletedAyah: null, expectedWordIndex: position.expectedWordIndex,
    });
  });

  it("does not let the final word finish an ayah that was not reached", () => {
    expect(follow(at(2), "العالمين").shouldAdvance).toBe(false);
    expect(follow(at(2), "رب العالمين").shouldAdvance).toBe(false);
    expect(follow(at(7, { expectedWordIndex: 5 }), "الضالين").lastCompletedAyah).toBeNull();
    expect(follow(at(7, { expectedWordIndex: 8 }), "الضالين").lastCompletedAyah).toBeNull();
  });

  it("still catches a mid-ayah omission in a full repeat from the held word", () => {
    expect(follow(heldAt9(), "صراط الذين عليهم غير المغضوب عليهم ولا الضالين")).toMatchObject({
      reason: "mistake_to_correct", correctionFocus: { wordIndex: 3, kind: "missing" },
    });
  });
});

/*
 * Phone test, 22 Dec: 1:5 recited without وَإِيَّاكَ, twice. The teacher asked for
 * the ayah to be finished and never named the word.
 *
 * The transcripts are what a Whisper model wrote for real recitations of 1:5
 * with that word cut out: it often joins its و to the next word.
 */
describe("followRecitation — a skipped word before a last word heard almost right", () => {
  const ayah5 = "إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ";
  const recite = (transcript: string, position = createVerseFollowingPosition(1, 5)) => followRecitation({
    position, totalAyahs: 7,
    alignment: assessRecitationTranscript(ayah5, transcript),
    previousAyahAlignment: assessRecitationTranscript("مَـٰلِكِ يَوْمِ ٱلدِّينِ", transcript),
    nextAyahAlignment: assessRecitationTranscript("ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ", transcript),
  });
  const names = (wordIndex: number) => ({
    shouldAdvance: false, reason: "mistake_to_correct", expectedWordIndex: wordIndex, correctionFocus: { wordIndex },
  });

  it.each(["إياك نعبد نستعين", "إياك نعبد ونستعين", "إياك نعبد نستعيد"])(
    "names وَإِيَّاكَ the first time: %s", (transcript) => {
      expect(recite(transcript)).toMatchObject(names(3));
    });

  // Phone test, 23 Dec: the teacher taught نَعْبُدُ, which had been said.
  it.each([
    "إياك نعبدو نستعين", "إياك نعبود نستعين", "إياك نعبده نستعين", "إياك نعبدو ونستعين", "إياك أعبد نستعين",
  ])("names وَإِيَّاكَ although the word before it was heard differently: %s", (transcript) => {
    expect(recite(transcript)).toMatchObject(names(3));
  });

  it.each([
    ["the word before it is a different word altogether", "إياك قالوا نستعين"],
    ["that word was left out as well", "إياك نستعين"],
    ["nothing was left out", "إياك نعبدو وإياك نستعين"],
  ])("still names نَعْبُدُ when %s", (_why, transcript) => {
    expect(recite(transcript)).toMatchObject(names(2));
  });

  it.each(["إياك نعبد نفتعي", "إياك نعبد نتاعي", "إياك نعبد"])(
    "asks for the rest once, then teaches the word: %s", (transcript) => {
      const first = recite(transcript);
      expect(first).toMatchObject({ shouldAdvance: false, reason: "partial_progress", expectedWordIndex: 3 });
      expect(recite(transcript, toVerseFollowingPosition(first))).toMatchObject(names(3));
    });

  it("still completes the whole ayah, and its ending from where the learner was held", () => {
    expect(recite("إياك نعبد وإياك نستعين").reason).toBe("ayah_completed");
    const held = toVerseFollowingPosition(recite("إياك نعبد"));
    expect(recite("وإياك نستعين", held).reason).toBe("ayah_completed");
    expect(recite("إياك نعبد وإياك نستعين", held).reason).toBe("ayah_completed");
  });

  it("never lets a word heard almost right complete an ayah", () => {
    expect(recite("إياك نعبد وإياك ونستعين")).toMatchObject({ shouldAdvance: false, expectedWordIndex: 4 });
    expect(recite("إياك نعبد وإياك نستعيد")).toMatchObject({ shouldAdvance: false, expectedWordIndex: 4 });
  });

  it("never accepts 1:5 without the word, whatever else was heard and however often", () => {
    const heard = ["إياك", "نعبد", "نعبدو", "نستعين", "ونستعين", "نستعيد"];
    const sequences: string[][] = [];
    const extend = (words: string[]) => {
      if (words.length) sequences.push(words);
      if (words.length < 4) for (const word of heard) extend([...words, word]);
    };
    extend([]);
    // Every place the lesson can be held after such attempts, tried in turn.
    const places = [1];
    for (const place of places) {
      for (const words of sequences) {
        const result = recite(words.join(" "), { ...createVerseFollowingPosition(1, 5), expectedWordIndex: place, attemptsOnCurrentAyah: place > 1 ? 1 : 0 });
        expect(result.shouldAdvance, `${place}: ${words.join(" ")}`).toBe(false);
        if (!places.includes(result.expectedWordIndex)) places.push(result.expectedWordIndex);
      }
    }
    expect(places).not.toContain(4);
  });

  it("leaves a learner who pauses for breath in a long ayah alone", () => {
    const long = "ٱللَّهُ لَآ إِلَـٰهَ إِلَّا هُوَ ٱلْحَىُّ ٱلْقَيُّومُ لَا تَأْخُذُهُۥ سِنَةٌ وَلَا نَوْمٌ";
    const pause = (position = createVerseFollowingPosition(2, 255)) => followRecitation({
      position, totalAyahs: 286, alignment: assessRecitationTranscript(long, "الله لا إله إلا هو"),
    });
    const first = pause();
    expect(first).toMatchObject({ reason: "partial_progress", expectedWordIndex: 6 });
    expect(pause(toVerseFollowingPosition(first)).reason).toBe("partial_progress");
  });
});

/* Phone retest, 23 Dec: 1:5 without وَإِيَّاكَ ended in "couldn't match". */
describe("followRecitation — a skipped word after an opening word that was not made out", () => {
  const recite = (transcript: string, position = createVerseFollowingPosition(1, 5)) => followRecitation({
    position, totalAyahs: 7,
    alignment: assessRecitationTranscript("إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ", transcript),
    previousAyahAlignment: assessRecitationTranscript("مَـٰلِكِ يَوْمِ ٱلدِّينِ", transcript),
    nextAyahAlignment: assessRecitationTranscript("ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ", transcript),
  });

  it.each(["هياك نعبد نستعين", "فياك نعبد نستعين", "بياك نعبود نستعين", "8-إياك نعبدنا استعين", "نعبد نستعين"])(
    "names the skipped word, never the opening one: %s", (transcript) => {
      expect(recite(transcript)).toMatchObject({
        shouldAdvance: false, lastCompletedAyah: null, reason: "mistake_to_correct", correctionFocus: { wordIndex: 3 },
      });
    });

  it("names it again on a second try from there", () => {
    const held = toVerseFollowingPosition(recite("هياك نعبد نستعين"));
    expect(recite("هياك نعبد نستعين", held)).toMatchObject({ shouldAdvance: false, correctionFocus: { wordIndex: 3 } });
  });

  it.each(["هياك نعبد وإياك نستعين", "نعبد وإياك نستعين"])("accuses nobody when nothing later was skipped: %s", (transcript) => {
    expect(recite(transcript)).toMatchObject({ shouldAdvance: false, correctionFocus: null });
  });

  it.each(["قالوا نعم", "إياكنعبدنستعين", "مالك يوم الدين إياك نعبد نستعين"])("still names nothing without the evidence: %s", (transcript) => {
    expect(recite(transcript).correctionFocus).toBeNull();
  });
});
