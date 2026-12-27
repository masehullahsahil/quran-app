import { resemblesArabicWord } from "@shared/verseFollowing";
import type { CoachTextRef } from "./coachLocale";
import { detachedParticleOf, needsBothLams, openingLetterNamesOf, standardSpellingsOf } from "./uthmaniSpelling";

export type WordStatus = "matched" | "review" | "missing" | "extra";

export type WordAssessment = {
  expected: string;
  heard: string | null;
  status: WordStatus;
  wordIndex: number | null;
};

export type RecitationAssessment = {
  expectedWords: WordAssessment[];
  extraWords: WordAssessment[];
  matchedCount: number;
  totalWords: number;
  score: number;
  corrections: WordAssessment[];
  /**
   * The deterministic next step as a locale key, never English text.
   * Resolved in the learner's language by `createCoachSummary` — the
   * alignment itself must not choose a language.
   */
  fallbackNextStep: CoachTextRef;
};

const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u06D6-\u06ED\u0640]/g;
const PUNCTUATION = /[\u060C\u061B\u061F،؛؟.!,:;"'()\[\]{}]/g;
const DIRECTIONAL_MARKS = /[\u200C-\u200F\u202A-\u202E\u2066-\u2069]/g;
const SMALL_ALEF = /\u0670/g;

export function hasArabicScript(text: string): boolean {
  for (const char of text.normalize("NFKC")) {
    const code = char.codePointAt(0) ?? 0;
    if (
      (code >= 0x0600 && code <= 0x06ff) ||
      (code >= 0x0750 && code <= 0x077f) ||
      (code >= 0x08a0 && code <= 0x08ff) ||
      (code >= 0xfb50 && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff)
    ) {
      return true;
    }
  }
  return false;
}

export function normaliseArabicToken(token: string): string {
  return token
    .normalize("NFKC")
    .replace(DIRECTIONAL_MARKS, "")
    .replace(DIACRITICS, "")
    .replace(/رحمٰن/g, "رحمن")
    .replace(/اللٰه/g, "الله")
    .replace(SMALL_ALEF, "ا")
    .replace(PUNCTUATION, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/گ/g, "ك")
    .replace(/[یێ]/g, "ي")
    .trim();
}

export function tokenizeArabic(text: string): string[] {
  return text
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => Boolean(word) && Boolean(normaliseArabicToken(word)));
}

/**
 * An ayah number written against the word (8-إياك). Apart from it, the number is
 * a token of its own and costs nothing; joined on, it made a word heard exactly
 * read as another word. Only digits and dashes go: every letter heard stays.
 */
const NUMBER_BEFORE = /^[\d\u0660-\u0669\u06F0-\u06F9\-–—]+([\u0621-\u06D3])/;
const NUMBER_AFTER = /([\u0621-\u065F\u0670-\u06D3])[\d\u0660-\u0669\u06F0-\u06F9\-–—]+$/;

function heardTokens(transcript: string): string[] {
  return tokenizeArabic(transcript).map((word) => word.replace(NUMBER_BEFORE, "$1").replace(NUMBER_AFTER, "$1"));
}

/** An expected word prepared for comparison. */
type SpelledWord = {
  /** Every folded spelling that counts as this word. */
  spellings: Set<string>;
  /** Its own letters, when they count only if heard in the Uthmani script too. */
  uthmaniOnly: string | null;
  particle: string | null;
  /** The names of its letters, folded, for an opening such as الٓمٓ. */
  letterNames: readonly (readonly string[])[] | null;
};
type HeardWord = { folded: string; uthmani: boolean };

function spelledWord(word: string): SpelledWord {
  const own = normaliseArabicToken(word);
  const uthmaniOnly = needsBothLams(word) ? own : null;
  return {
    spellings: new Set(own ? [...(uthmaniOnly ? [] : [own]), ...standardSpellingsOf(word)] : []),
    uthmaniOnly,
    particle: detachedParticleOf(word),
    letterNames: openingLetterNamesOf(word),
  };
}

const heardWord = (word: string): HeardWord => ({ folded: normaliseArabicToken(word), uthmani: word.includes("\u0670") });

function matchesWord(expected: SpelledWord, heard: HeardWord): boolean {
  return expected.spellings.has(heard.folded) || (heard.uthmani && heard.folded === expected.uthmaniOnly);
}

/** One expected word heard as its detached particle and the rest: يا أيها. */
function matchesJoined(expected: SpelledWord, first: HeardWord, second: HeardWord): boolean {
  return expected.particle === first.folded && expected.spellings.has(first.folded + second.folded);
}

/**
 * How many heard words, from `at`, spell this opening out by its letters: three
 * for الٓمٓ heard as ألف لام ميم. 0 unless every letter is there, in order, and
 * nothing else is. The names may come joined (ياسين).
 */
function letterNamesHeard({ letterNames }: SpelledWord, heard: readonly HeardWord[], at: number): number {
  if (!letterNames) return 0;
  let said = "";
  for (let count = 1; count <= letterNames.length && at + count <= heard.length; count += 1) {
    said += heard[at + count - 1].folded;
    const rest = letterNames.reduce<string[]>((left, names) => left.flatMap((text) => (
      names.filter((name) => text.startsWith(name)).map((name) => text.slice(name.length))
    )), [said]);
    if (rest.includes("")) return count;
  }
  return 0;
}

/**
 * Whether two written words are the same word, allowing for the Uthmani and
 * standard spellings of it, including a detached يا. Text only: harakat are
 * ignored on both sides, so a mistake in a short vowel alone is outside what
 * this can see.
 */
export function isSameArabicWord(expected: string, heard: string): boolean {
  const word = spelledWord(expected);
  const said = tokenizeArabic(heard).map(heardWord);
  if (said.length && letterNamesHeard(word, said, 0) === said.length) return true;
  const [first, second, ...rest] = said;
  if (!first || rest.length) return false;
  return second ? matchesJoined(word, first, second) : matchesWord(word, first);
}

type AlignmentCost = {
  edits: number;
  matches: number;
  /** Words heard differently that still resemble the word they sit on. */
  likenesses: number;
};

/**
 * `joined`: a particle the expected word joins on, heard as its own word (يا أيها).
 * `letters`: an opening heard as the names of its letters (ألف لام ميم).
 */
type AlignmentStep = "matched" | "joined" | "letters" | "review" | "missing" | "extra";

function isBetterAlignment(candidate: AlignmentCost, current: AlignmentCost): boolean {
  if (candidate.edits !== current.edits) return candidate.edits < current.edits;
  if (candidate.matches !== current.matches) return candidate.matches > current.matches;
  return candidate.likenesses > current.likenesses;
}

/**
 * Align a known ayah against a transcript. This is deliberately a textual
 * recall check: it does not claim to judge tajwid, makharij, pitch, or rhythm.
 */
export function assessRecitationTranscript(expectedArabic: string, transcript: string): RecitationAssessment {
  const expectedWords = tokenizeArabic(expectedArabic);
  const heardWords = heardTokens(transcript);
  const spelled = expectedWords.map(spelledWord);
  const heardSpelled = heardWords.map(heardWord);
  const assessment: WordAssessment[] = [];
  const extras: WordAssessment[] = [];

  // Build an optimal global alignment instead of making a one-token lookahead
  // decision. Besides minimizing edits, prefer alignments that preserve more
  // exact matches; this matters for repeated words and equally cheap edit paths.
  // Between paths still equal, a word heard differently belongs to the word it
  // resembles: in 1:5 without وإياك the last word can come back as ونستعين, and
  // placed on وإياك it would hide which word was left out.
  const costs: AlignmentCost[][] = Array.from({ length: expectedWords.length + 1 }, () =>
    Array.from({ length: heardWords.length + 1 }, () => ({ edits: 0, matches: 0, likenesses: 0 })),
  );
  const steps: (AlignmentStep | null)[][] = Array.from({ length: expectedWords.length + 1 }, () =>
    Array.from({ length: heardWords.length + 1 }, () => null),
  );

  for (let expectedIndex = expectedWords.length; expectedIndex >= 0; expectedIndex -= 1) {
    for (let heardIndex = heardWords.length; heardIndex >= 0; heardIndex -= 1) {
      if (expectedIndex === expectedWords.length && heardIndex === heardWords.length) continue;

      const candidates: Array<{ step: AlignmentStep; cost: AlignmentCost }> = [];

      if (expectedIndex < expectedWords.length && heardIndex < heardWords.length) {
        const exact = matchesWord(spelled[expectedIndex], heardSpelled[heardIndex]);
        const next = costs[expectedIndex + 1][heardIndex + 1];
        candidates.push({
          step: exact ? "matched" : "review",
          cost: {
            edits: next.edits + (exact ? 0 : 1),
            matches: next.matches + (exact ? 1 : 0),
            likenesses: next.likenesses
              + (!exact && resemblesArabicWord(expectedWords[expectedIndex], heardWords[heardIndex]) ? 1 : 0),
          },
        });
      }

      if (
        expectedIndex < expectedWords.length &&
        heardIndex + 1 < heardWords.length &&
        matchesJoined(spelled[expectedIndex], heardSpelled[heardIndex], heardSpelled[heardIndex + 1])
      ) {
        const next = costs[expectedIndex + 1][heardIndex + 2];
        candidates.push({ step: "joined", cost: { ...next, matches: next.matches + 1 } });
      }

      const letters = expectedIndex < expectedWords.length ? letterNamesHeard(spelled[expectedIndex], heardSpelled, heardIndex) : 0;
      if (letters) {
        const next = costs[expectedIndex + 1][heardIndex + letters];
        candidates.push({ step: "letters", cost: { ...next, matches: next.matches + 1 } });
      }

      if (expectedIndex < expectedWords.length) {
        const next = costs[expectedIndex + 1][heardIndex];
        candidates.push({ step: "missing", cost: { ...next, edits: next.edits + 1 } });
      }

      if (heardIndex < heardWords.length) {
        const next = costs[expectedIndex][heardIndex + 1];
        candidates.push({ step: "extra", cost: { ...next, edits: next.edits + 1 } });
      }

      let best = candidates[0];
      for (const candidate of candidates.slice(1)) {
        if (isBetterAlignment(candidate.cost, best.cost)) best = candidate;
      }
      costs[expectedIndex][heardIndex] = best.cost;
      steps[expectedIndex][heardIndex] = best.step;
    }
  }

  let expectedIndex = 0;
  let heardIndex = 0;

  while (expectedIndex < expectedWords.length || heardIndex < heardWords.length) {
    const step = steps[expectedIndex][heardIndex];

    if (step === "matched" || step === "review") {
      const expected = expectedWords[expectedIndex];
      const heard = heardWords[heardIndex];
      assessment.push({ expected, heard, status: "matched", wordIndex: expectedIndex + 1 });
      if (step === "review") assessment[assessment.length - 1].status = "review";
      expectedIndex += 1;
      heardIndex += 1;
      continue;
    }

    if (step === "joined" || step === "letters") {
      const count = step === "joined" ? 2 : letterNamesHeard(spelled[expectedIndex], heardSpelled, heardIndex);
      assessment.push({
        expected: expectedWords[expectedIndex],
        heard: heardWords.slice(heardIndex, heardIndex + count).join(" "),
        status: "matched",
        wordIndex: expectedIndex + 1,
      });
      expectedIndex += 1;
      heardIndex += count;
      continue;
    }

    if (step === "missing") {
      assessment.push({ expected: expectedWords[expectedIndex], heard: null, status: "missing", wordIndex: expectedIndex + 1 });
      expectedIndex += 1;
      continue;
    }

    if (step === "extra") {
      extras.push({ expected: "", heard: heardWords[heardIndex], status: "extra", wordIndex: null });
      heardIndex += 1;
      continue;
    }

    throw new Error("Recitation alignment could not determine the next step");
  }

  const matchedCount = assessment.filter((word) => word.status === "matched").length;
  const corrections = [...assessment.filter((word) => word.status !== "matched"), ...extras];
  const score = expectedWords.length ? Math.round((matchedCount / expectedWords.length) * 100) : 0;
  const firstCorrection = corrections[0];
  const fallbackNextStep: CoachTextRef = firstCorrection?.wordIndex
    ? { key: "feedback.nextStepRepeatFromWord", params: { word: firstCorrection.wordIndex } }
    : { key: "feedback.nextStepReplayReference" };

  return {
    expectedWords: assessment,
    extraWords: extras,
    matchedCount,
    totalWords: expectedWords.length,
    score,
    corrections,
    fallbackNextStep,
  };
}
