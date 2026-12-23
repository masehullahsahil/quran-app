/**
 * What Tilawa heard, in this app's own words. Pure: no audio, no model, no DOM.
 *
 * Tilawa runs beside the tutor for staff to compare and decides nothing. The one
 * rule that matters here: only a `confirmed` event is a finding. `suspected` is
 * the checker's working state and `uncertain` means it could not tell, so
 * neither may ever look like a correction.
 *
 * ## Word numbers
 *
 * The tutor numbers words from Quran.com's verse text, leaving out pause marks.
 * Checked over all 6,236 ayahs, that is Tilawa's numbering too. Quran.com's
 * separate word list, which the word recordings use, joins two words in four
 * ayahs. `quranComWordPosition` converts to that list and nothing else may
 * apply it: shifting a tutor comparison by it would be one word off.
 */
import type { LiveRecognitionState } from "@shared/liveRecitation";
import { ruleCheck, type RuleNote, type RuleSites } from "./ruleEvidence";

export type TilawaWord = { surah: number; ayah: number; word: number };

/** The parts of Tilawa's events this app reads. Heard sounds are never kept. */
export type TilawaEvent =
  | { type: "position"; state: "acquiring" | "locked" | "ambiguous" | "lost"; word: TilawaWord | null; timeMs: number }
  | {
      type: "checker";
      id: string;
      state: "suspected" | "confirmed" | "resolved" | "uncertain";
      errorClass: string;
      location: TilawaWord;
      timeMs: number;
    };

export type ShadowMistake = "missing" | "wrong" | "extra";
export type ShadowFinding = { id: string; mistake: ShadowMistake; wordIndex: number; atMs: number };

export type ShadowTurn = {
  surah: number;
  ayah: number;
  /** Words in the ayah as the tutor counts them. */
  totalWords: number;
  /** Where the tutor expects this turn to start. Earlier words are not missing. */
  fromWord: number;
  /** Set when nothing here can be compared, with the reason. */
  abstained: "word-count-differs" | null;
  recognitionState: LiveRecognitionState;
  /** The furthest word followed with a firm position. 0 before any. */
  heardThroughWordIndex: number;
  /** Confirmed only. */
  findings: ShadowFinding[];
  /** Letter and tajweed remarks, kept apart from findings because they are often wrong. */
  ruleNotes: RuleNote[];
  /** Where each rule can be checked in this ayah. Null when rules are not being checked. */
  ruleSites: RuleSites | null;
};

const MISTAKES: Readonly<Record<string, ShadowMistake>> = {
  omitted_word: "missing",
  skipped_passage: "missing",
  wrong_word: "wrong",
  added_word: "extra",
};

const LETTER = /[\u0621-\u063A\u0641-\u064A\u0671]/;

/** Words in an ayah as the tutor's server counts them: a pause mark on its own is not one. */
export function countQuranWords(ayah: string): number {
  return ayah.split(/\s+/).filter((token) => LETTER.test(token)).length;
}

export function startShadowTurn(input: {
  surah: number;
  ayah: number;
  totalWords: number;
  fromWord: number;
  /** Words in the same ayah in Tilawa's reference; null when it has no such ayah. */
  tilawaWords: number | null;
}): ShadowTurn {
  return {
    surah: input.surah,
    ayah: input.ayah,
    totalWords: input.totalWords,
    fromWord: Math.max(1, input.fromWord),
    abstained: input.totalWords > 0 && input.tilawaWords === input.totalWords ? null : "word-count-differs",
    recognitionState: "tentative",
    heardThroughWordIndex: 0,
    findings: [],
    ruleNotes: [],
    ruleSites: null,
  };
}

export function applyTilawaEvent(turn: ShadowTurn, event: TilawaEvent, atMs: number = event.timeMs): ShadowTurn {
  if (turn.abstained) return turn;
  const here = (word: TilawaWord) => word.surah === turn.surah && word.ayah === turn.ayah
    && word.word >= 1 && word.word <= turn.totalWords;

  if (event.type === "position") {
    if (event.state === "lost" || event.state === "ambiguous") return { ...turn, recognitionState: "uncertain" };
    if (event.state !== "locked" || !event.word || !here(event.word)) return turn;
    return {
      ...turn,
      recognitionState: turn.recognitionState === "confirmed-skip" ? "confirmed-skip" : "stable-progress",
      heardThroughWordIndex: Math.max(turn.heardThroughWordIndex, event.word.word),
    };
  }

  if (!here(event.location) || event.location.word < turn.fromWord) return turn;
  const mistake = MISTAKES[event.errorClass];
  if (!mistake) return withRuleNote(turn, event, atMs);

  if (event.state === "confirmed") {
    if (turn.findings.some((finding) => finding.id === event.id)) return turn;
    return {
      ...turn,
      recognitionState: mistake === "missing" ? "confirmed-skip" : turn.recognitionState,
      findings: [...turn.findings, { id: event.id, mistake, wordIndex: event.location.word, atMs }],
    };
  }
  if (event.state === "suspected") {
    return mistake === "missing" && turn.recognitionState !== "confirmed-skip"
      ? { ...turn, recognitionState: "possible-skip" }
      : turn;
  }
  // Resolved or uncertain: whatever was suspected under this id is withdrawn.
  const findings = turn.findings.filter((finding) => finding.id !== event.id);
  const stillSkipped = findings.some((finding) => finding.mistake === "missing");
  return {
    ...turn,
    findings,
    recognitionState: stillSkipped ? "confirmed-skip" : event.state === "uncertain" ? "uncertain" : "stable-progress",
  };
}

function withRuleNote(turn: ShadowTurn, event: Extract<TilawaEvent, { type: "checker" }>, atMs: number): ShadowTurn {
  const check = ruleCheck(event.errorClass);
  if (!check || event.state === "suspected") return turn;
  const others = turn.ruleNotes.filter((note) => note.id !== event.id);
  if (event.state === "resolved") return { ...turn, ruleNotes: others };
  const wordIndex = event.location.word;
  return {
    ...turn,
    ruleNotes: [...others, {
      id: event.id, ...check, wordIndex, state: event.state, atMs,
      wordsLater: Math.max(0, turn.heardThroughWordIndex - wordIndex),
    }],
  };
}

/** The first of the two words Quran.com's word list writes as one. */
const JOINED_IN_WORD_LIST: Readonly<Record<string, number>> = {
  "2:181": 3, // بَعْدَ مَا
  "8:6": 4, // بَعْدَ مَا
  "13:37": 8, // بَعْدَ مَا
  "37:130": 3, // إِلْ يَاسِينَ
};

/** Where a tutor word sits in Quran.com's word list. The same number, bar four ayahs. */
export function quranComWordPosition(surah: number, ayah: number, wordIndex: number): number {
  const joined = JOINED_IN_WORD_LIST[`${surah}:${ayah}`];
  return joined !== undefined && wordIndex > joined ? wordIndex - 1 : wordIndex;
}
