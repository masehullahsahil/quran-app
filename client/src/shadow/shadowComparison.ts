/**
 * Tilawa beside the current tutor, one turn at a time. Pure.
 *
 * Word numbers, reasons and times only: no audio, no transcript, no Quran text.
 */
import type { LiveWordOmittedEvent } from "@shared/liveRecitation";
import type { VerseFollowingResult } from "@shared/verseFollowing";
import type { Rule, RuleNote, RuleSites } from "./ruleEvidence";
import type { MuaalemTake } from "./muaalemLive";
import type { ShadowMistake, ShadowTurn } from "./tilawaAdapter";

export type ShadowVerdict = {
  kind: "completed" | "mistake" | "unfinished" | "uncertain" | "none";
  /** The word in question: the mistake, or the first word not reached. */
  wordIndex: number | null;
  mistake: ShadowMistake | null;
  /** From the learner's microphone opening to this answer. */
  atMs: number | null;
};

export type ShadowAgreement =
  | "same"
  | "different-word"
  | "only-tilawa"
  | "only-current"
  | "position-differs"
  | "not-compared";

/**
 * What staff said the take was, before looking at either answer. With a `rule`,
 * the word was said but one rule in it was broken on purpose. `wordIndex` is null
 * until staff say which word: a guess would score a real catch as a miss.
 */
export type TakePlan = { kind: "clean" } | { kind: "planted"; wordIndex: number | null; rule?: Rule };

export type ShadowRow = {
  turnId: string;
  surah: number;
  ayah: number;
  totalWords: number;
  current: ShadowVerdict;
  tilawa: ShadowVerdict;
  /** Tilawa numbers this ayah's words differently, so its answer is not used. */
  abstained: boolean;
  /** Letter and tajweed evidence. Null when it was not asked for, or the ayah is not compared. */
  rules: {
    notes: RuleNote[]; sites: RuleSites; fromWord: number; throughWord: number;
    /** The word the take ended on. Null when Tilawa had lost its place, so the reciter may have gone on. */
    stoppedOn: number | null;
  } | null;
  /** Quran Muaalem on the same take. "failed" when it was asked and could not answer for all of it. */
  muaalem?: MuaalemTake | "failed" | null;
  /** Time spent computing over length of audio. Above 1 cannot keep up. */
  computeRatio: number | null;
  plan: TakePlan | null;
};

export const NO_VERDICT: ShadowVerdict = { kind: "none", wordIndex: null, mistake: null, atMs: null };

export const ruleEvidence = (turn: ShadowTurn): ShadowRow["rules"] => (turn.abstained || !turn.ruleSites ? null : {
  notes: turn.ruleNotes, sites: turn.ruleSites, fromWord: turn.fromWord, throughWord: turn.heardThroughWordIndex,
  stoppedOn: turn.recognitionState === "uncertain" ? null : turn.heardThroughWordIndex,
});

/** The same takes with Muaalem's notes in place of Tilawa's, over the same words, so the two compare. */
export const muaalemRows = (rows: readonly ShadowRow[]): ShadowRow[] => rows.flatMap((row) => {
  if (!row.rules || !row.muaalem || row.muaalem === "failed") return [];
  const { notes, throughWord } = row.muaalem;
  return [{ ...row, rules: { ...row.rules, notes, throughWord, stoppedOn: throughWord || null } }];
});

export function tilawaVerdict(turn: ShadowTurn, endedAtMs: number): ShadowVerdict {
  if (turn.abstained) return NO_VERDICT;
  const first = [...turn.findings].sort((a, b) => a.wordIndex - b.wordIndex || a.atMs - b.atMs)[0];
  if (first) return { kind: "mistake", wordIndex: first.wordIndex, mistake: first.mistake, atMs: first.atMs };
  if (turn.heardThroughWordIndex >= turn.totalWords) return { kind: "completed", wordIndex: null, mistake: null, atMs: endedAtMs };
  if (turn.heardThroughWordIndex === 0) return { kind: "uncertain", wordIndex: null, mistake: null, atMs: endedAtMs };
  return { kind: "unfinished", wordIndex: turn.heardThroughWordIndex + 1, mistake: null, atMs: endedAtMs };
}

/** The tutor's answer to a finished recording. */
export function currentVerdict(
  following: Pick<VerseFollowingResult, "reason" | "expectedWordIndex" | "correctionFocus">,
  atMs: number,
): ShadowVerdict {
  switch (following.reason) {
    case "ayah_completed":
    case "surah_completed":
      return { kind: "completed", wordIndex: null, mistake: null, atMs };
    case "mistake_to_correct":
      return {
        kind: "mistake",
        wordIndex: following.correctionFocus?.wordIndex ?? following.expectedWordIndex,
        mistake: following.correctionFocus && following.correctionFocus.kind !== "missing" ? "wrong" : "missing",
        atMs,
      };
    case "partial_progress":
      return { kind: "unfinished", wordIndex: following.expectedWordIndex, mistake: null, atMs };
    default:
      return { kind: "uncertain", wordIndex: null, mistake: null, atMs };
  }
}

/** The tutor stopped the learner during the ayah for a skipped word. */
export function currentOmission(omission: Pick<LiveWordOmittedEvent, "targetWordIndex">, atMs: number): ShadowVerdict {
  return { kind: "mistake", wordIndex: omission.targetWordIndex, mistake: "missing", atMs };
}

export function agreement({ current, tilawa }: Pick<ShadowRow, "current" | "tilawa">): ShadowAgreement {
  if (current.kind === "none" || tilawa.kind === "none") return "not-compared";
  if (current.kind === "mistake" && tilawa.kind === "mistake") {
    return current.wordIndex === tilawa.wordIndex ? "same" : "different-word";
  }
  if (tilawa.kind === "mistake") return "only-tilawa";
  if (current.kind === "mistake") return "only-current";
  return current.kind === tilawa.kind && current.wordIndex === tilawa.wordIndex ? "same" : "position-differs";
}

/** Takes the Phase 1 test asks for. */
export const PLANNED_TAKES = 16;

export type TakeScore = {
  clean: number;
  planted: number;
  tilawaFalse: number;
  currentFalse: number;
  tilawaCaught: number;
  currentCaught: number;
  /** Planted takes left out because they do not say which word, or name one the ayah does not have. */
  needsWord: number;
  /**
   * Null until there are enough marked takes of both kinds. Covers the two
   * accuracy bars only; whether a phone ran smoothly is for a person to say.
   */
  passes: boolean | null;
};

/** The word a mistake was planted at. Null when it was not given or is not in the ayah. */
export const plantedWord = ({ plan, totalWords }: Pick<ShadowRow, "plan" | "totalWords">): number | null => (
  plan?.kind === "planted" && plan.wordIndex !== null && plan.wordIndex <= totalWords ? plan.wordIndex : null
);

/** A planted mistake counts as caught when the answer names that very word. */
const names = (verdict: ShadowVerdict, wordIndex: number) =>
  (verdict.kind === "mistake" || verdict.kind === "unfinished") && verdict.wordIndex === wordIndex;

export function scoreTakes(rows: readonly ShadowRow[]): TakeScore {
  const score: TakeScore = { clean: 0, planted: 0, tilawaFalse: 0, currentFalse: 0, tilawaCaught: 0, currentCaught: 0, needsWord: 0, passes: null };
  for (const row of rows) {
    // A take only one side answered would credit or blame the other for nothing.
    if (!row.plan || agreement(row) === "not-compared") continue;
    const wordIndex = plantedWord(row);
    if (row.plan.kind === "planted" && wordIndex === null) { score.needsWord += 1; continue; }
    // Every word was said, so this says nothing about following words. `scoreRules` counts it.
    if (row.plan.kind === "planted" && row.plan.rule) continue;
    if (wordIndex === null) {
      score.clean += 1;
      if (row.tilawa.kind === "mistake") score.tilawaFalse += 1;
      if (row.current.kind === "mistake") score.currentFalse += 1;
    } else {
      score.planted += 1;
      if (names(row.tilawa, wordIndex)) score.tilawaCaught += 1;
      if (names(row.current, wordIndex)) score.currentCaught += 1;
    }
  }
  if (score.clean > 0 && score.planted > 0 && score.clean + score.planted >= PLANNED_TAKES) {
    score.passes = score.tilawaFalse === 0 && score.tilawaCaught > 0 && score.tilawaCaught >= score.currentCaught;
  }
  return score;
}
