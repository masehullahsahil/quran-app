/**
 * Verse-following / memorization position tracking.
 *
 * This module answers one question: while a learner recites from memory, which
 * ayah and which word are they expected to be reciting next? It is deliberately
 * deterministic and conservative — a position only moves when the transcript
 * alignment carries enough textual evidence that the expected ayah was actually
 * recited, and it stays put whenever the evidence is ambiguous.
 *
 * Scope boundary: this is transcript-based word recall only. Nothing here
 * observes or judges tajwid, makhraj, pronunciation, madd, ghunnah, pitch, or
 * rhythm. Those remain the concern of a qualified teacher and of the separate,
 * confidence-gated Quran-aware acoustic evaluator (shared/quranEvaluation.ts).
 *
 * It also does not re-implement word alignment. It consumes the result of the
 * existing dynamic-programming aligner (server/recitation.ts) as evidence, via
 * the structural `TranscriptAlignment` type below.
 */

/** Word-level statuses produced by the existing transcript aligner. */
export type AlignedWordStatus = "matched" | "review" | "missing" | "extra";

/** One aligned word. Structurally the aligner's `WordAssessment`. */
export type AlignedWord = {
  expected: string;
  heard: string | null;
  status: AlignedWordStatus;
  /** 1-based index into the expected ayah, or null for a word only heard. */
  wordIndex: number | null;
};

/**
 * The subset of the aligner's result the tracker reads. Declared structurally so
 * `RecitationAssessment` is assignable without the shared layer depending on the
 * server, and without a second alignment implementation existing anywhere.
 */
export type TranscriptAlignment = {
  expectedWords: AlignedWord[];
  extraWords: AlignedWord[];
  matchedCount: number;
  totalWords: number;
  score: number;
};

/**
 * What the learner is doing, as far as the transcript can show:
 *
 * - `following`  — on the expected ayah, moving forward through it.
 * - `correcting` — on the expected ayah, with a specific word to go back and fix
 *   (or with the wrong ayah recited, so this one needs another attempt).
 * - `uncertain`  — not enough usable evidence to move anything: silence, noise,
 *   or words that belong to no ayah nearby.
 * - `completed`  — the final ayah of the surah was recited with strong evidence.
 *
 * Exported as a tuple as well so the tRPC input schema validates the same list.
 */
export const VERSE_FOLLOWING_STATES = ["following", "correcting", "uncertain", "completed"] as const;

export type VerseFollowingState = (typeof VERSE_FOLLOWING_STATES)[number];

/**
 * How much textual evidence this attempt carried. A bounded enum, not a
 * probability: the aligner reports word matches, and inventing a numeric
 * confidence from them would be fake precision.
 */
export const VERSE_FOLLOWING_EVIDENCE = ["none", "weak", "partial", "strong"] as const;
export type VerseFollowingEvidence = (typeof VERSE_FOLLOWING_EVIDENCE)[number];

/** Why the tracker decided what it decided. Stable enough to branch UI copy on. */
export const VERSE_FOLLOWING_REASONS = [
  "no_transcript",
  "too_little_evidence",
  "noisy_transcript",
  "previous_ayah_repeated",
  "next_ayah_started_early",
  "partial_progress",
  "mistake_to_correct",
  "ayah_completed",
  "surah_completed",
] as const;
export type VerseFollowingReason = (typeof VERSE_FOLLOWING_REASONS)[number];

/** The word the learner should return to before or during the next attempt. */
export type VerseCorrectionFocus = {
  /** 1-based index into the expected ayah. */
  wordIndex: number;
  expectedArabic: string;
  kind: "missing" | "review";
};

/** The durable position a Study session carries between attempts. */
export type VerseFollowingPosition = {
  currentSurah: number;
  currentAyah: number;
  /** 1-based index of the word the learner is expected to recite next. */
  expectedWordIndex: number;
  /** Highest ayah confidently completed in this surah, or null. */
  lastCompletedAyah: number | null;
  state: VerseFollowingState;
  /** Attempts spent on `currentAyah` without advancing. */
  attemptsOnCurrentAyah: number;
};

/**
 * The tracker's output contract. It is the *updated* position (the ayah and word
 * the learner should recite next) plus the decision that produced it, so a caller
 * can store the result directly with `toVerseFollowingPosition`.
 */
export type VerseFollowingResult = VerseFollowingPosition & {
  evidence: VerseFollowingEvidence;
  /** True when this attempt moved the position off the ayah it was on. */
  shouldAdvance: boolean;
  /** The ayah after `currentAyah`, or null at the end of the surah. */
  nextAyah: number | null;
  correctionFocus: VerseCorrectionFocus | null;
  reason: VerseFollowingReason;
};

export type VerseFollowingInput = {
  position: VerseFollowingPosition;
  /** Number of ayahs in the surah being memorised. */
  totalAyahs: number;
  /** Alignment of this attempt's transcript against the expected ayah. */
  alignment: TranscriptAlignment | null;
  /** Same transcript aligned against the previous ayah, when it is known. */
  previousAyahAlignment?: TranscriptAlignment | null;
  /** Same transcript aligned against the next ayah, when it is known. */
  nextAyahAlignment?: TranscriptAlignment | null;
  /** False when transcription failed or returned nothing usable. */
  transcriptUsable?: boolean;
};

/**
 * Advancement thresholds. They are intentionally strict: the cost of holding a
 * learner on an ayah they already know is one extra repetition, while the cost of
 * advancing on a stray matching word is losing the learner's place entirely.
 */
const ADVANCE_COVERAGE = 0.75;
/** At most one consecutive expected word may be unaccounted for. */
const MAX_GAP_RUN = 1;
/** Coverage below this is not treated as meaningful progress through the ayah. */
const PARTIAL_COVERAGE = 0.4;
/** A neighbouring ayah has to be this well covered before it explains the audio. */
const NEIGHBOUR_COVERAGE = 0.6;
/** Matched words needed before a next-ayah alignment counts as "started early". */
const NEIGHBOUR_MIN_MATCHES = 2;
/**
 * A learner held within this many words of the end may finish the ayah from
 * there, starting up to this many words before the word they were held on.
 */
const ENDING_REACH = 2;

export function createVerseFollowingPosition(surah: number, ayah: number): VerseFollowingPosition {
  return {
    currentSurah: surah,
    currentAyah: ayah,
    expectedWordIndex: 1,
    lastCompletedAyah: null,
    state: "following",
    attemptsOnCurrentAyah: 0,
  };
}

/** Strips the decision fields, leaving the position to carry into the next attempt. */
export function toVerseFollowingPosition(result: VerseFollowingResult): VerseFollowingPosition {
  return {
    currentSurah: result.currentSurah,
    currentAyah: result.currentAyah,
    expectedWordIndex: result.expectedWordIndex,
    lastCompletedAyah: result.lastCompletedAyah,
    state: result.state,
    attemptsOnCurrentAyah: result.attemptsOnCurrentAyah,
  };
}

function expectedWordCount(alignment: TranscriptAlignment): number {
  return alignment.totalWords > 0
    ? alignment.totalWords
    : alignment.expectedWords.filter((word) => word.wordIndex !== null).length;
}

function matchedIndexes(alignment: TranscriptAlignment): number[] {
  const indexes: number[] = [];
  for (const word of alignment.expectedWords) {
    if (word.status === "matched" && word.wordIndex !== null) indexes.push(word.wordIndex);
  }
  return indexes;
}

/** Matches at or after `from`. Kept separate so the coverage maths reads plainly. */
function matchesAtOrAfter(matched: number[], from: number): number {
  return matched.filter((index) => index >= from).length;
}

function heardWordCount(alignment: TranscriptAlignment): number {
  return alignment.expectedWords.filter((word) => word.heard !== null).length + alignment.extraWords.length;
}

/**
 * The letters of a word as the aligner sees them, so a word is recognised at its
 * other places in the ayah despite pause marks or short vowels. A long alif
 * counts as a letter: مَلِك is not مَـٰلِك.
 */
const lettersOf = (word: string) => word
  .normalize("NFKC")
  .replace(/[^\u0621-\u063A\u0641-\u064A\u0670\u0671]/g, "")
  .replace(/ى\u0670?/g, "ي")
  .replace(/[أإآٱ]/g, "ا");

/**
 * Whether a word that was not recognised is close enough to `expected` to show
 * that the learner reached it: a joining و or ف in front, or one letter apart.
 *
 * Evidence of *place* only. It never makes a word count as recited, so it can
 * hold an ayah back and can never complete one.
 */
export function resemblesArabicWord(expected: string, heard: string | null): boolean {
  if (!heard) return false;
  const said = lettersOf(heard).replace(/\u0670/g, "ا");
  if (!said) return false;
  // The small alif is written out in some words of a transcript and left out of
  // others; which one is the recogniser's habit, not the learner's.
  const letters = lettersOf(expected);
  return [letters.replace(/\u0670/g, "ا"), letters.replace(/\u0670/g, "")].some((wanted) => (
    wanted.length >= 4 && (
      (/^[وف]/.test(said) && said.slice(1) === wanted) || withinOneLetter(wanted, said)
    )
  ));
}

function withinOneLetter(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1;
  let end = 0;
  while (
    end < left.length - start && end < right.length - start &&
    left[left.length - 1 - end] === right[right.length - 1 - end]
  ) end += 1;
  return Math.max(left.length, right.length) - start - end <= 1;
}

/** Letter changes between two words, for comparing likenesses only. */
function letterDistance(left: string, right: string): number {
  const a = lettersOf(left);
  const b = lettersOf(right);
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/**
 * The word that was left out, when the first imperfect word is only a word
 * heard differently.
 *
 * 1:5 without وَإِيَّاكَ is often written إياك نعبدو نستعين. Something was heard for
 * نَعْبُدُ and nothing at all for وَإِيَّاكَ, so the omission is what is certain, and the
 * one to teach. Teaching نَعْبُدُ would correct a word the learner did say.
 *
 * Each word heard differently before it must belong where it sits: it resembles
 * that word, or directly precedes the omission, shares at least half its letters
 * and is closer to its own word than to the omitted one. Otherwise which of them was left out is not known,
 * and the first gap stands. Chooses what to teach; never completes an ayah.
 *
 * The opening word is the exception. A microphone that opened a moment late
 * clips it, and a transcriber garbles it (هياك نعبد نستعين), whatever the learner
 * said; it is never taught for that reason. It does not hide a later omission
 * either, as long as every word between the two was heard in its place.
 *
 * Asked for the ending, a learner may rightly start further on. Nothing at all
 * heard for the opening word then means that, and is left alone.
 */
function omissionBehindMisheardWords(alignment: TranscriptAlignment, firstGap: number, nearEnd: boolean): AlignedWord | null {
  const words = alignment.expectedWords.filter((word) => word.wordIndex !== null && word.wordIndex >= firstGap);
  const opening = words[0]?.wordIndex === 1;
  if (!opening && words[0]?.status !== "review") return null;
  const at = words.findIndex((word, index) => word.status === "missing" && index > 0);
  if (at < 1) return null;
  const omitted = words[at];

  const heardInPlace = (word: AlignedWord, index: number, before: AlignedWord[]) => {
    if (word.status === "matched") return true;
    if (word.status !== "review") return false;
    if (resemblesArabicWord(word.expected, word.heard)) return true;
    const directlyBefore = before.slice(index).every((next) => next.status === "review");
    if (!directlyBefore || word.heard === null) return false;
    const distance = letterDistance(word.heard, word.expected);
    const longest = Math.max(lettersOf(word.heard).length, lettersOf(word.expected).length);
    return distance * 2 <= longest && distance < letterDistance(word.heard, omitted.expected);
  };
  const before = words.slice(0, at);
  const belongs = before.every(heardInPlace) || (
    // Two words heard exactly, besides: with less, the place itself is a guess.
    opening && at > 1 && !(nearEnd && words[0].status === "missing") && before.slice(1).every(heardInPlace) && matchedIndexes(alignment).length >= 2
  );
  const wentPast = words.slice(at + 1).some((word) => word.status === "matched" || (
    word.status === "review" && resemblesArabicWord(word.expected, word.heard) && !resemblesArabicWord(omitted.expected, word.heard)
  ));
  return belongs && wentPast ? omitted : null;
}

/**
 * Whether the attempt is exactly the rest of the ayah: an unbroken run ending on
 * the final word, starting no later than the word the learner was held on.
 *
 * Compared by word rather than by index, because the aligner credits a word that
 * occurs twice (عليهم in 1:7) to the first place it fits. Anything else heard rules it
 * out, except the same words said again.
 */
function recitesTheEnding(alignment: TranscriptAlignment, total: number, resumeAt: number): boolean {
  const matched = alignment.expectedWords.filter((word) => word.status === "matched");
  const start = total - matched.length + 1;
  if (!matched.length || start > resumeAt || start < Math.max(1, resumeAt - ENDING_REACH)) return false;

  const ending = alignment.expectedWords.slice(-matched.length);
  const endsWithTheSameWords = matched.every((word, at) => {
    const wanted = lettersOf(ending[at].expected);
    return word === ending[at] || lettersOf(word.expected) === wanted || lettersOf(word.heard ?? "") === wanted;
  });
  if (!endsWithTheSameWords) return false;

  const recited = new Set(matched.map((word) => word.heard));
  return [...alignment.expectedWords, ...alignment.extraWords]
    .every((word) => word.heard === null || recited.has(word.heard));
}

/** Share of a neighbouring ayah that the same transcript accounts for. */
function neighbourCoverage(alignment: TranscriptAlignment | null | undefined): number {
  if (!alignment) return 0;
  const total = expectedWordCount(alignment);
  return total ? matchedIndexes(alignment).length / total : 0;
}

function stay(
  position: VerseFollowingPosition,
  patch: {
    state: VerseFollowingState;
    evidence: VerseFollowingEvidence;
    reason: VerseFollowingReason;
    expectedWordIndex?: number;
    correctionFocus?: VerseCorrectionFocus | null;
    totalAyahs: number;
  },
): VerseFollowingResult {
  return {
    currentSurah: position.currentSurah,
    currentAyah: position.currentAyah,
    expectedWordIndex: patch.expectedWordIndex ?? position.expectedWordIndex,
    lastCompletedAyah: position.lastCompletedAyah,
    state: patch.state,
    attemptsOnCurrentAyah: position.attemptsOnCurrentAyah + 1,
    evidence: patch.evidence,
    shouldAdvance: false,
    nextAyah: position.currentAyah < patch.totalAyahs ? position.currentAyah + 1 : null,
    correctionFocus: patch.correctionFocus ?? null,
    reason: patch.reason,
  };
}

/**
 * Decide where the learner is after one recorded attempt.
 *
 * The rules, in the order they are applied:
 *  1. No usable transcript at all — hold the position, report `uncertain`.
 *  2. Too few heard words to act on — hold the position.
 *     Exception to 2 and 5: a learner already held near the end may finish by
 *     reciting just the rest of the ayah, even if that is one word.
 *  3. A neighbouring ayah explains the audio better than this one (the previous
 *     ayah was repeated, or the next one was started early) — hold the position
 *     and ask for a retry of the expected ayah. Checked before the "nothing
 *     matched" case below, because a learner reciting the wrong ayah matches
 *     nothing of the expected one.
 *  3b. Nothing of the expected ayah matched and no neighbour explains it — hold.
 *  4. Far more unexpected words than expected ones — treat as noise, hold.
 *  5. Enough of the expected ayah was recited, its final word was matched, and no
 *     run of words already recited past are unaccounted for — advance one ayah.
 *  5b. A learner held on a word who comes back without it a second time is taught
 *     that word instead of being asked to finish the ayah again.
 *  6. Otherwise the learner is part-way through: stay on the ayah and move the
 *     expected word to the first word not yet accounted for. A gap at the
 *     ayah's opening word never becomes a correction — the tracker fails
 *     closed there instead of accusing word 1.
 */
export function followRecitation(input: VerseFollowingInput): VerseFollowingResult {
  const { position, totalAyahs, alignment } = input;
  const transcriptUsable = input.transcriptUsable ?? true;

  if (!transcriptUsable || !alignment || expectedWordCount(alignment) === 0) {
    return stay(position, { state: "uncertain", evidence: "none", reason: "no_transcript", totalAyahs });
  }

  const total = expectedWordCount(alignment);
  const matched = matchedIndexes(alignment);
  const heard = heardWordCount(alignment);

  // A learner who resumes mid-ayah leaves the earlier words looking "missing".
  // When every match sits at or after the expected word, read the attempt as a
  // continuation of the ayah and judge only the part that was attempted.
  const resumeAt = Math.min(Math.max(position.expectedWordIndex, 1), total);
  const matchesBefore = matched.filter((index) => index < resumeAt).length;
  const matchesFrom = matched.length - matchesBefore;
  const windowStart = resumeAt > 1 && matchesFrom > 0 && matchesBefore === 0 ? resumeAt : 1;
  const windowSize = total - windowStart + 1;

  const coverage = windowSize > 0 ? matchesAtOrAfter(matched, windowStart) / windowSize : 0;
  const lastMatched = matched.reduce((highest, index) => (index > highest ? index : highest), 0);

  let firstGap = total + 1;
  let maxGapRun = 0;
  let gapRun = 0;
  for (let index = windowStart; index <= total; index += 1) {
    if (matched.indexOf(index) >= 0) {
      gapRun = 0;
      continue;
    }
    if (firstGap > total) firstGap = index;
    gapRun += 1;
    if (gapRun > maxGapRun) maxGapRun = gapRun;
  }

  // Close to the end, an attempt that leaves out the opening is another try at
  // the ending, not a loss of the words already recited. Keep the place.
  const nearEnd = resumeAt > 1 && total - resumeAt <= ENDING_REACH;
  const omitted = omissionBehindMisheardWords(alignment, firstGap, nearEnd);
  if (omitted?.wordIndex) firstGap = omitted.wordIndex;
  const gapWord = alignment.expectedWords.find(
    (word) => word.wordIndex === firstGap && (word.status === "missing" || word.status === "review"),
  );
  const keepsPlace = nearEnd && firstGap === 1;
  const correctionFocus: VerseCorrectionFocus | null = gapWord?.wordIndex && !keepsPlace
    ? { wordIndex: gapWord.wordIndex, expectedArabic: gapWord.expected, kind: gapWord.status as "missing" | "review" }
    : null;
  const nextExpectedWord = keepsPlace ? resumeAt : Math.min(firstGap, total);
  const finishesFromHere = nearEnd && recitesTheEnding(alignment, total, resumeAt);

  // 2. Nothing worth acting on: silence, or a syllable or two of noise.
  if (heard < Math.min(2, total) && !finishesFromHere) {
    return stay(position, {
      state: "uncertain",
      evidence: heard === 0 ? "none" : "weak",
      reason: heard === 0 ? "no_transcript" : "too_little_evidence",
      totalAyahs,
    });
  }

  // A later word heard almost right shows the learner went past the missing one
  // just as an exact one does, as long as nothing at all was heard in its place.
  const reachedNearly = gapWord?.status === "missing" && alignment.expectedWords.some((word) => (
    word.status === "review" && word.wordIndex !== null && word.wordIndex > firstGap &&
    resemblesArabicWord(word.expected, word.heard) && !resemblesArabicWord(gapWord.expected, word.heard)
  ));
  const passedTheGap = firstGap <= total && (omitted !== null || lastMatched > firstGap || reachedNearly);
  const sufficient = finishesFromHere || (
    coverage >= ADVANCE_COVERAGE &&
    maxGapRun <= MAX_GAP_RUN &&
    !passedTheGap &&
    // The ayah's own last word must have been heard. Stopping one word short, or
    // ending on a different word, is not a finished ayah.
    lastMatched === total &&
    matched.length >= Math.min(2, total)
  );

  // 3. The same audio fits a neighbouring ayah better than the expected one.
  if (!sufficient) {
    const previousCoverage = neighbourCoverage(input.previousAyahAlignment);
    if (previousCoverage >= NEIGHBOUR_COVERAGE && previousCoverage > coverage) {
      return stay(position, {
        state: "correcting",
        evidence: "weak",
        reason: "previous_ayah_repeated",
        expectedWordIndex: position.expectedWordIndex,
        totalAyahs,
      });
    }

    const nextAlignment = input.nextAyahAlignment ?? null;
    const nextMatches = nextAlignment ? matchedIndexes(nextAlignment).length : 0;
    if (nextAlignment && nextMatches >= NEIGHBOUR_MIN_MATCHES && neighbourCoverage(nextAlignment) > coverage) {
      return stay(position, {
        state: "correcting",
        evidence: "weak",
        reason: "next_ayah_started_early",
        expectedWordIndex: nextExpectedWord,
        correctionFocus,
        totalAyahs,
      });
    }
  }

  // 3b. Words were heard, but none of them belong to the expected ayah and no
  // neighbouring ayah explains them either. Hold the position rather than guess.
  if (matched.length === 0) {
    return stay(position, {
      state: "uncertain",
      evidence: "weak",
      reason: "too_little_evidence",
      totalAyahs,
    });
  }

  // 4. Far more unexpected words than the ayah has: transcription noise, not recall.
  if (alignment.extraWords.length > total) {
    return stay(position, {
      state: "uncertain",
      evidence: coverage >= PARTIAL_COVERAGE ? "partial" : "weak",
      reason: "noisy_transcript",
      expectedWordIndex: nextExpectedWord,
      correctionFocus,
      totalAyahs,
    });
  }

  // 5. Enough evidence that the expected ayah was recited through to its end.
  if (sufficient) {
    const isLastAyah = position.currentAyah >= totalAyahs;
    return {
      currentSurah: position.currentSurah,
      currentAyah: isLastAyah ? position.currentAyah : position.currentAyah + 1,
      expectedWordIndex: 1,
      lastCompletedAyah: position.currentAyah,
      state: isLastAyah ? "completed" : "following",
      attemptsOnCurrentAyah: 0,
      evidence: "strong",
      shouldAdvance: !isLastAyah,
      nextAyah: !isLastAyah && position.currentAyah + 2 <= totalAyahs ? position.currentAyah + 2 : null,
      correctionFocus: null,
      reason: isLastAyah ? "surah_completed" : "ayah_completed",
    };
  }

  // A gap at the ayah's opening word is never a correctable mistake. The first
  // word is the position most vulnerable to a clipped microphone start and to
  // ASR spelling instability at the utterance boundary (the incremental live
  // tracker already refuses to name it for the same reason), so neither a
  // "missing" nor a "review" verdict there is strong enough evidence to accuse
  // the learner of missing a specific Quran word. Fail closed instead.
  if (passedTheGap && firstGap === 1) {
    return stay(position, {
      state: "uncertain",
      evidence: "weak",
      reason: "too_little_evidence",
      expectedWordIndex: nextExpectedWord,
      totalAyahs,
    });
  }

  // 5b. Held on this very word already, and here again without it: having been
  // asked to finish did not help, so asking the same again would only loop. Only
  // for a learner who recited right up to it, and then either is near the end or
  // went on with something that was not recognised. A learner taking a breath in
  // the middle of a long ayah does neither.
  const heldHereBefore = position.attemptsOnCurrentAyah > 0 && position.expectedWordIndex === firstGap;
  const recitedUpToIt = firstGap > 1 && lastMatched === firstGap - 1;
  const wentOn = alignment.extraWords.length > 0
    || alignment.expectedWords.some((word) => word.status === "review" && (word.wordIndex ?? 0) >= firstGap);
  const missedAgain = correctionFocus !== null && heldHereBefore && recitedUpToIt && (nearEnd || wentOn);
  const needsCorrection = passedTheGap || missedAgain;

  // 6. Part-way through the ayah. A gap the learner has already recited past is a
  // mistake to return to; a gap at the end simply means they stopped there.
  return stay(position, {
    state: needsCorrection ? "correcting" : "following",
    evidence: coverage >= PARTIAL_COVERAGE ? "partial" : "weak",
    reason: needsCorrection ? "mistake_to_correct" : "partial_progress",
    expectedWordIndex: nextExpectedWord,
    correctionFocus,
    totalAyahs,
  });
}

