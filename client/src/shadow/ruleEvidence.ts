/**
 * Evidence for each letter and tajweed rule: stage 1 of docs/roadmap.md. Pure.
 *
 * Staff only. A note is what Tilawa claims, not what is true: in our trials it
 * missed most planted mistakes and flagged correct readings. Nothing here may
 * reach a learner, and nothing here holds audio or a heard sound. "makhraj, qaf
 * or kaf, word 4" is as much as is kept.
 */
import type { PronunciationErrorClass } from "@tilawa/core";
import { plantedWord, type ShadowRow } from "./shadowComparison";

export const RULES = ["makhraj", "vowels", "shaddah", "madd", "ghunnah", "qalqalah", "heavy-light"] as const;
export type Rule = (typeof RULES)[number];

const perRule = <T,>(make: () => T) => Object.fromEntries(RULES.map((rule) => [rule, make()])) as Record<Rule, T>;

/** What each rule really covers in Tilawa 2.5.1, read from its code. Narrower than the name. */
export const RULE_COVERAGE: Readonly<Record<Rule, string>> = {
  makhraj: "eleven groups of letters often swapped, at most one slip in a word",
  vowels: "a wrong, dropped or mis-lengthened vowel, at most one slip in a word",
  shaddah: "missing shaddah only",
  madd: "required long madds, and madd before a stop, held too short; never too long",
  ghunnah: "a missing held ghunnah on ن or م, including ikhfa; not idgham into و or ي",
  qalqalah: "missing qalqalah only",
  "heavy-light": "ر and ل only; the seven heavy letters are not checked",
};

/** Typed from Tilawa's own list, so a new version with a new check will not compile until it is placed. */
const CHECKS: Readonly<Record<PronunciationErrorClass, { rule: Rule; detail: string | null }>> = {
  short_vowel: { rule: "vowels", detail: "short vowel" },
  long_vowel: { rule: "vowels", detail: "long vowel" },
  vowel_length: { rule: "vowels", detail: "short or long" },
  consonant_h_ha: { rule: "makhraj", detail: "ح/ه" },
  consonant_ain_hamza: { rule: "makhraj", detail: "ع/ء" },
  consonant_sad_sin: { rule: "makhraj", detail: "ص/س" },
  consonant_dad_dal: { rule: "makhraj", detail: "ض/د" },
  consonant_ta_ta: { rule: "makhraj", detail: "ط/ت" },
  consonant_qaf_kaf: { rule: "makhraj", detail: "ق/ك" },
  consonant_dhal_zay: { rule: "makhraj", detail: "ذ/ز/د" },
  consonant_tha_sin: { rule: "makhraj", detail: "ث/س/ت" },
  consonant_zha_dhal: { rule: "makhraj", detail: "ظ/ذ/ز/ض" },
  consonant_kha_ha: { rule: "makhraj", detail: "خ/ح/غ" },
  consonant_shin_sin: { rule: "makhraj", detail: "ش/س" },
  missing_shadda: { rule: "shaddah", detail: null },
  madd_natural: { rule: "madd", detail: null },
  tafkheem: { rule: "heavy-light", detail: null },
  ghunna: { rule: "ghunnah", detail: null },
  qalqalah: { rule: "qalqalah", detail: null },
};

export function ruleCheck(errorClass: string): { rule: Rule; detail: string | null } | null {
  return Object.hasOwn(CHECKS, errorClass) ? CHECKS[errorClass as PronunciationErrorClass] : null;
}

export type RuleNote = {
  id: string;
  rule: Rule;
  /** Which letters or vowels were in question. Never which one was heard. */
  detail: string | null;
  wordIndex: number;
  /** "uncertain" is Tilawa declining to judge. It is never a flag. */
  state: "confirmed" | "uncertain";
  atMs: number;
  /** Words the reciter had gone on by when the note came. Over 0 is too late to be live. */
  wordsLater: number;
};

/** The words of one ayah where Tilawa can check each rule. */
export type RuleSites = Record<Rule, number[]> & {
  /** Words before the last whose madd Tilawa checks only if the reciter stops there. It never says whether they did. */
  maddIfStopped: number[];
};

/** One ayah of Tilawa's `ref-v3`: sounds, where each word starts, and one digit per sound for each rule. */
export type ReferenceAyah = {
  p: string;
  o: number[];
  aux: { gem: string; madd: string; ghunna: string; qalqalah: string };
  /** The kind of madd each word ends with when the reciter stops on it. */
  wm: number[];
};

const SWAPPED_LETTERS = new Set("قكصسضدطتحهعءذزثظخغش");
const VOWELS = new Set("aiuAIU");
/** ں is the hidden noon of ikhfa. */
const NASALS = new Set("نمں");
/** muttasil, lazim, before a stop, muttasil at a stop. The rest are never flagged. */
const JUDGED_MADDS = new Set("3457");
const NATURAL_MADD = "1";
const MADD_BEFORE_A_STOP = 5;

/** Tilawa's own rule: the word's last long vowel, not its last sound, is natural until the reciter stops. */
function maddNeedsStop(ayah: ReferenceAyah, index: number): boolean {
  if (ayah.wm[index] !== MADD_BEFORE_A_STOP || index === ayah.o.length - 1) return false;
  // The sound before the next word is the mark between words.
  for (let at = ayah.o[index + 1] - 3; at >= ayah.o[index]; at -= 1) {
    if ("AIU".includes(ayah.p[at])) return ayah.aux.madd[at] === NATURAL_MADD;
  }
  return false;
}

export function ruleSites(ayah: ReferenceAyah): RuleSites {
  const sites: RuleSites = { ...perRule((): number[] => []), maddIfStopped: [] };
  ayah.o.forEach((start, index) => {
    const end = ayah.o[index + 1] ?? ayah.p.length;
    const here = new Set<Rule>();
    for (let at = start; at < end; at += 1) {
      const sound = ayah.p[at];
      if (SWAPPED_LETTERS.has(sound)) here.add("makhraj");
      if (VOWELS.has(sound)) here.add("vowels");
      if (ayah.aux.gem[at] === "1" && !VOWELS.has(sound)) here.add("shaddah");
      if (JUDGED_MADDS.has(ayah.aux.madd[at])) here.add("madd");
      if (ayah.aux.ghunna[at] === "2" && NASALS.has(sound)) here.add("ghunnah");
      if ("12".includes(ayah.aux.qalqalah[at])) here.add("qalqalah");
      if (sound === "ر" || sound === "ل") here.add("heavy-light");
    }
    for (const rule of Array.from(here)) sites[rule].push(index + 1);
    if (!here.has("madd") && maddNeedsStop(ayah, index)) sites.maddIfStopped.push(index + 1);
  });
  return sites;
}

export type RuleScore = {
  /** Takes with this mistake planted at a word where it can be heard, that got that far. */
  planted: number;
  caught: number;
  unsure: number;
  /** Words with this rule recited in clean takes, and how many were flagged. */
  cleanWords: number;
  cleanFlagged: number;
  /** For caught mistakes: how many words later the answer came. */
  wordsLater: number[];
};

export function scoreRules(rows: readonly ShadowRow[]): Record<Rule, RuleScore> {
  const scores = perRule((): RuleScore => ({ planted: 0, caught: 0, unsure: 0, cleanWords: 0, cleanFlagged: 0, wordsLater: [] }));

  for (const row of rows) {
    const { plan, rules } = row;
    if (!plan || !rules) continue;
    const planted = plantedWord(row);
    // A confirmed note proves its word was reached, even when the word follower is behind or has lost its place.
    const reached = Math.max(rules.throughWord, ...rules.notes.filter((note) => note.state === "confirmed").map((note) => note.wordIndex));
    // A word nobody reached says nothing about the rule in it.
    const recited = (wordIndex: number) => wordIndex >= rules.fromWord && wordIndex <= reached;
    const notes = (rule: Rule, wordIndex: number, state: RuleNote["state"]) =>
      rules.notes.filter((note) => note.rule === rule && note.wordIndex === wordIndex && note.state === state);

    // Where madd needs a stop, count the word the take ended on and any Tilawa answered for. A pause it said
    // nothing about cannot be seen, so its false flags may look a little worse here than they are.
    const stoppedAt = (wordIndex: number) => (wordIndex === rules.stoppedOn && wordIndex === reached)
      || rules.notes.some((note) => note.rule === "madd" && note.wordIndex === wordIndex);
    const checked = (rule: Rule) => (rule === "madd"
      ? [...rules.sites.madd, ...rules.sites.maddIfStopped.filter(stoppedAt)]
      : rules.sites[rule]);

    if (plan.kind === "clean") {
      for (const rule of RULES) {
        for (const wordIndex of checked(rule).filter(recited)) {
          scores[rule].cleanWords += 1;
          if (notes(rule, wordIndex, "confirmed").length) scores[rule].cleanFlagged += 1;
        }
      }
    } else if (plan.rule && planted !== null && recited(planted) && (
      rules.sites[plan.rule].includes(planted)
      // Staff who plant a madd here are asked to stop on it, so take their word for it.
      || (plan.rule === "madd" && rules.sites.maddIfStopped.includes(planted))
    )) {
      const score = scores[plan.rule];
      const [note] = notes(plan.rule, planted, "confirmed");
      score.planted += 1;
      if (note) {
        score.caught += 1;
        score.wordsLater.push(note.wordsLater);
      } else if (notes(plan.rule, planted, "uncertain").length) score.unsure += 1;
    }
  }
  return scores;
}
