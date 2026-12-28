import type { CorrectionTarget, FocusedWordResult } from "@shared/wordCorrection";
import { isSameArabicWord, normaliseArabicToken, tokenizeArabic } from "./recitation";

export type ValidatedCorrectionTarget = CorrectionTarget & {
  canonicalArabic: string;
};

/**
 * Whisper sometimes writes a final short /i/ as ya. Keep that compatibility
 * local to a canonical target that actually ends in kasra; making it a global
 * Arabic equivalence would conflate unrelated words. It applies to every
 * accepted spelling: إِلَـٰهِ heard as إلهي, وَيَـٰقَوْمِ as ويا قومي.
 */
function isFocusedEquivalent(expectedArabic: string, heardArabic: string): boolean {
  if (isSameArabicWord(expectedArabic, heardArabic)) return true;

  const expectedHasFinalKasra = /\u0650[\u0610-\u061A\u064B-\u065F\u06D6-\u06ED\u0640\u0670]*$/.test(
    expectedArabic.normalize("NFKC"),
  );
  const heard = tokenizeArabic(heardArabic).map(normaliseArabicToken).join(" ");
  return expectedHasFinalKasra && heard.endsWith("ي") && isSameArabicWord(expectedArabic, heard.slice(0, -1));
}

/** The most words one Quran word is heard as: the five letters of كٓهيعٓصٓ, named. */
const MAX_WORDS_HEARD = 5;

/** Whether the words are the target, once or repeated. A detached يا stays with its word, and so do letter names. */
function isOnlyTheTarget(expectedArabic: string, heardWords: string[]): boolean {
  let at = 0;
  while (at < heardWords.length) {
    let count = 1;
    while (count <= MAX_WORDS_HEARD && !isFocusedEquivalent(expectedArabic, heardWords.slice(at, at + count).join(" "))) count += 1;
    if (count > MAX_WORDS_HEARD) return false;
    at += count;
  }
  return true;
}

export function validateCorrectionTarget(input: {
  expectedArabic: string;
  surah: number;
  ayah: number;
  target: CorrectionTarget | null | undefined;
}): ValidatedCorrectionTarget | null {
  const { target } = input;
  if (!target || target.surah !== input.surah || target.ayah !== input.ayah) return null;

  const expectedWords = tokenizeArabic(input.expectedArabic);
  if (!Number.isInteger(target.targetWordIndex) || target.targetWordIndex < 1 || target.targetWordIndex > expectedWords.length) {
    return null;
  }

  const canonicalArabic = expectedWords[target.targetWordIndex - 1];
  if (!isSameArabicWord(canonicalArabic, target.expectedArabic)) return null;
  return { ...target, canonicalArabic };
}

/**
 * Answers one deliberately narrow question: does the transcript support the
 * exact target word? Extra different words make the result ambiguous rather
 * than turning any Arabic output into success.
 */
export function evaluateFocusedWordTranscript(
  target: ValidatedCorrectionTarget,
  transcript: string,
): FocusedWordResult {
  const heardWords = tokenizeArabic(transcript);
  if (heardWords.length === 0) return { recognition: "unknown", reason: "ambiguous_transcript" };

  if (isOnlyTheTarget(target.canonicalArabic, heardWords)) return { recognition: "recognised", reason: "target_recognised" };
  if (heardWords.length === 1) return { recognition: "not-recognised", reason: "different_word" };
  return { recognition: "unknown", reason: "ambiguous_transcript" };
}
