import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { RULES, ruleCheck, ruleSites, scoreRules, type ReferenceAyah, type Rule, type RuleNote, type RuleSites } from "./ruleEvidence";
import { NO_VERDICT, scoreTakes, type ShadowRow, type ShadowVerdict, type TakePlan } from "./shadowComparison";

const reference = JSON.parse(readFileSync(createRequire(import.meta.url).resolve("@tilawa/core/assets/ref-v3.json"), "utf8")) as {
  ayahs: (ReferenceAyah & { s: number; a: number; w: string[] })[];
};
const ayah = (surah: number, number: number) => reference.ayahs.find((one) => one.s === surah && one.a === number)!;

const none: RuleSites = { makhraj: [], vowels: [], shaddah: [], madd: [], ghunnah: [], qalqalah: [], "heavy-light": [] };
const note = (rule: Rule, wordIndex: number, patch: Partial<RuleNote> = {}): RuleNote =>
  ({ id: `${rule}${wordIndex}`, rule, detail: null, wordIndex, state: "confirmed", atMs: 1_000, wordsLater: 1, ...patch });
const completed: ShadowVerdict = { ...NO_VERDICT, kind: "completed", atMs: 1 };
const row = (plan: TakePlan | null, notes: RuleNote[], patch: Partial<NonNullable<ShadowRow["rules"]>> = {}): ShadowRow => ({
  turnId: "t", surah: 112, ayah: 1, totalWords: 4, current: completed, tilawa: completed, abstained: false, computeRatio: null, plan,
  rules: { notes, sites: { ...none, qalqalah: [2, 4], ghunnah: [3] }, fromWord: 1, throughWord: 4, ...patch },
});

describe("where a rule can be checked", () => {
  it("finds the words by rule in Al-Ikhlas 1: قُلْ هُوَ ٱللَّهُ أَحَدٌ", () => {
    expect(ruleSites(ayah(112, 1))).toMatchObject({ shaddah: [3], qalqalah: [4], ghunnah: [], madd: [], "heavy-light": [1, 3] });
  });

  it("knows ghunnah, ikhfa and qalqalah in the ayah our trial used, and not where ghunnah is not required", () => {
    // 5:109 ends: إِنَّكَ (12) أَنتَ (13) عَلَّـٰمُ (14) ٱلْغُيُوبِ (15)
    const sites = ruleSites(ayah(5, 109));
    expect(sites.ghunnah).toEqual([12, 13]);
    expect(sites.qalqalah).toContain(15);
  });

  it("does not offer heavy/light for a heavy letter Tilawa never judges", () => {
    // بِقَوْمٍ has ق and no ر or ل.
    const sounds: ReferenceAyah = { p: "بiقaوم", o: [0], aux: { gem: "000000", madd: "000000", ghunna: "000000", qalqalah: "000000" } };
    expect(ruleSites(sounds)).toEqual({ ...none, makhraj: [1], vowels: [1] });
  });

  it("stays inside the ayah, for every ayah", () => {
    for (const one of reference.ayahs) {
      for (const words of Object.values(ruleSites(one))) {
        expect(words.every((word, index) => word >= 1 && word <= one.w.length && word > (words[index - 1] ?? 0))).toBe(true);
      }
    }
  });

  it("places Tilawa's checks under a rule, and no word mistake or unknown check", () => {
    expect(ruleCheck("consonant_sad_sin")).toEqual({ rule: "makhraj", detail: "ص/س" });
    for (const other of ["omitted_word", "wrong_word", "toString", ""]) expect(ruleCheck(other)).toBeNull();
  });
});

describe("scoring by rule", () => {
  const planted = (rule: Rule, wordIndex: number): TakePlan => ({ kind: "planted", rule, wordIndex });

  it("counts a planted mistake as caught only for that rule at that word", () => {
    const score = scoreRules([
      row(planted("qalqalah", 2), [note("qalqalah", 2, { wordsLater: 2 })]),
      row(planted("qalqalah", 2), [note("qalqalah", 4)]),
      row(planted("qalqalah", 2), [note("ghunnah", 2)]),
      row(planted("qalqalah", 2), [note("qalqalah", 2, { state: "uncertain" })]),
    ]);
    expect(score.qalqalah).toMatchObject({ planted: 4, caught: 1, unsure: 1, wordsLater: [2] });
  });

  it("leaves out takes that could not have shown it", () => {
    const score = scoreRules([
      row(planted("qalqalah", 1), []), // no qalqalah in that word
      row(planted("qalqalah", 4), [], { throughWord: 3 }), // stopped before it
      row({ kind: "planted", wordIndex: 2 }, []), // a skipped word, not a rule
      row(null, [note("qalqalah", 2)]),
      { ...row(planted("qalqalah", 2), []), rules: null }, // rules were not checked
    ]);
    for (const rule of RULES) expect(score[rule].planted).toBe(0);
  });

  it("counts flags on clean takes against the words that were recited", () => {
    const score = scoreRules([
      row({ kind: "clean" }, [note("qalqalah", 4), note("ghunnah", 3, { state: "uncertain" })]),
      row({ kind: "clean" }, [], { throughWord: 3 }),
    ]);
    expect(score.qalqalah).toMatchObject({ cleanWords: 3, cleanFlagged: 1 });
    expect(score.ghunnah).toMatchObject({ cleanWords: 2, cleanFlagged: 0 });
  });

  it("keeps rule takes out of the 16 word-following takes", () => {
    const wordTakes = Array.from({ length: 16 }, (_, index) => row(index ? { kind: "clean" } : { kind: "planted", wordIndex: 2 }, []));
    expect(scoreTakes([...wordTakes, row(planted("ghunnah", 3), [])])).toEqual(scoreTakes(wordTakes));
  });
});
