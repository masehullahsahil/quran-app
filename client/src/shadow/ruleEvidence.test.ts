import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { RULES, ruleCheck, ruleSites, scoreRules, type ReferenceAyah, type Rule, type RuleNote, type RuleSites } from "./ruleEvidence";
import { NO_VERDICT, ruleEvidence, scoreTakes, type ShadowRow, type ShadowVerdict, type TakePlan } from "./shadowComparison";
import { applyTilawaEvent, startShadowTurn } from "./tilawaAdapter";

const reference = JSON.parse(readFileSync(createRequire(import.meta.url).resolve("@tilawa/core/assets/ref-v3.json"), "utf8")) as {
  ayahs: (ReferenceAyah & { s: number; a: number; w: string[] })[];
};
const ayah = (surah: number, number: number) => reference.ayahs.find((one) => one.s === surah && one.a === number)!;

const none: RuleSites = { makhraj: [], vowels: [], shaddah: [], madd: [], ghunnah: [], qalqalah: [], "heavy-light": [], maddIfStopped: [] };
const note = (rule: Rule, wordIndex: number, patch: Partial<RuleNote> = {}): RuleNote =>
  ({ id: `${rule}${wordIndex}`, rule, detail: null, wordIndex, state: "confirmed", atMs: 1_000, wordsLater: 1, ...patch });
const completed: ShadowVerdict = { ...NO_VERDICT, kind: "completed", atMs: 1 };
const row = (plan: TakePlan | null, notes: RuleNote[], patch: Partial<NonNullable<ShadowRow["rules"]>> = {}): ShadowRow => ({
  turnId: "t", surah: 112, ayah: 1, totalWords: 4, current: completed, tilawa: completed, abstained: false, computeRatio: null, plan,
  rules: { notes, sites: { ...none, qalqalah: [2, 4], ghunnah: [3] }, fromWord: 1, throughWord: 4, stoppedOn: patch.throughWord ?? 4, ...patch },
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
    const sounds: ReferenceAyah = { p: "بiقaوم", o: [0], aux: { gem: "000000", madd: "000000", ghunna: "000000", qalqalah: "000000" }, wm: [0] };
    expect(ruleSites(sounds)).toEqual({ ...none, makhraj: [1], vowels: [1] });
  });

  it("keeps apart a madd that is checked only if the reciter stops: ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ", () => {
    // Stopping on لِلَّهِ (2) makes its madd one Tilawa checks. The last word is always a stop.
    expect(ruleSites(ayah(1, 2))).toMatchObject({ madd: [4], maddIfStopped: [2] });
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

  it("takes a confirmed note as proof the word was reached, when the word follower is behind", () => {
    const behind = { throughWord: 3 };
    expect(scoreRules([row(planted("qalqalah", 4), [note("qalqalah", 4)], behind)]).qalqalah).toMatchObject({ planted: 1, caught: 1 });
    const clean = scoreRules([row({ kind: "clean" }, [note("qalqalah", 4)], behind)]);
    expect(clean.qalqalah).toMatchObject({ cleanWords: 2, cleanFlagged: 1 });
    // "Not sure" is no proof of anything.
    expect(scoreRules([row(planted("qalqalah", 4), [note("qalqalah", 4, { state: "uncertain" })], behind)]).qalqalah.planted).toBe(0);
  });

  it("counts a madd that needs a stop only where the reciter stopped", () => {
    const sites: RuleSites = { ...none, madd: [4], maddIfStopped: [2] };
    const madd = (...rows: ShadowRow[]) => scoreRules(rows).madd;
    // Read straight through: word 2 was never checked, so it must not count as a clean pass.
    expect(madd(row({ kind: "clean" }, [], { sites }))).toMatchObject({ cleanWords: 1, cleanFlagged: 0 });
    expect(madd(row({ kind: "clean" }, [], { sites, throughWord: 2 }))).toMatchObject({ cleanWords: 1, cleanFlagged: 0 });
    // Neither is proof of a stop: another rule confirmed there, or Tilawa losing its place after it.
    expect(madd(row({ kind: "clean" }, [note("vowels", 2)], { sites, throughWord: 1 }))).toMatchObject({ cleanWords: 0 });
    expect(madd(row({ kind: "clean" }, [], { sites, throughWord: 2, stoppedOn: null }))).toMatchObject({ cleanWords: 0 });
    // Nor is the word the follower ended on, when a later one was confirmed.
    expect(madd(row({ kind: "clean" }, [note("vowels", 3)], { sites, throughWord: 2 }))).toMatchObject({ cleanWords: 0 });
    // A flag there is proof it was checked, and must not be lost.
    expect(madd(row({ kind: "clean" }, [note("madd", 2)], { sites }))).toMatchObject({ cleanWords: 2, cleanFlagged: 1 });
    expect(madd(row(planted("madd", 2), [note("madd", 2)], { sites }), row(planted("madd", 2), [], { sites })))
      .toMatchObject({ planted: 2, caught: 1 });
    // Only madd changes at a stop.
    expect(scoreRules([row(planted("vowels", 2), [], { sites })]).vowels.planted).toBe(0);
  });

  it("knows the take stopped on a word only while Tilawa still had its place", () => {
    const at = (state: "locked" | "lost", word: number) =>
      ({ type: "position", state, timeMs: 1, word: { surah: 1, ayah: 2, word } }) as const;
    const turn = { ...startShadowTurn({ surah: 1, ayah: 2, totalWords: 4, fromWord: 1, tilawaWords: 4 }), ruleSites: none };
    const followed = applyTilawaEvent(turn, at("locked", 2));
    expect(ruleEvidence(followed)).toMatchObject({ throughWord: 2, stoppedOn: 2 });
    expect(ruleEvidence(applyTilawaEvent(followed, at("lost", 2)))).toMatchObject({ throughWord: 2, stoppedOn: null });
  });

  it("keeps rule takes out of the 16 word-following takes", () => {
    const wordTakes = Array.from({ length: 16 }, (_, index) => row(index ? { kind: "clean" } : { kind: "planted", wordIndex: 2 }, []));
    expect(scoreTakes([...wordTakes, row(planted("ghunnah", 3), [])])).toEqual(scoreTakes(wordTakes));
  });
});
