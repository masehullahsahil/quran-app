import { describe, expect, it } from "vitest";
import { tokenizeArabic } from "../../../server/recitation";
import {
  applyTilawaEvent,
  countQuranWords,
  quranComWordPosition,
  startShadowTurn,
  type ShadowTurn,
  type TilawaEvent,
} from "./tilawaAdapter";

const turn = (patch: Partial<Parameters<typeof startShadowTurn>[0]> = {}) =>
  startShadowTurn({ surah: 1, ayah: 2, totalWords: 4, fromWord: 1, tilawaWords: 4, ...patch });
const position = (word: number, state = "locked", ayah = 2) =>
  ({ type: "position", state, word: { surah: 1, ayah, word }, timeMs: word * 100 }) as TilawaEvent;
const checker = (state: string, errorClass = "omitted_word", word = 3, id = "e1", ayah = 2) =>
  ({ type: "checker", id, state, errorClass, location: { surah: 1, ayah, word }, timeMs: 900 }) as TilawaEvent;
const after = (start: ShadowTurn, ...events: TilawaEvent[]) => events.reduce((now, event) => applyTilawaEvent(now, event), start);

describe("what Tilawa heard, in the tutor's terms", () => {
  it.each(["suspected", "uncertain", "resolved"])("never turns a %s mistake into a finding", (state) => {
    for (const errorClass of ["omitted_word", "wrong_word", "added_word", "skipped_passage"]) {
      const result = after(turn(), position(2), checker(state, errorClass), position(4));
      expect(result.findings).toEqual([]);
      expect(result.recognitionState).not.toBe("confirmed-skip");
    }
  });

  it("reports a confirmed one, once", () => {
    const result = after(turn(), checker("suspected"), checker("confirmed"), checker("confirmed"), position(4));
    expect(result.findings).toEqual([{ id: "e1", mistake: "missing", wordIndex: 3, atMs: 900 }]);
    expect(result.recognitionState).toBe("confirmed-skip");
  });

  it.each(["resolved", "uncertain"])("withdraws a finding that is later %s", (state) => {
    const result = after(turn(), checker("confirmed"), checker(state));
    expect(result.findings).toEqual([]);
    expect(result.recognitionState).toBe(state === "resolved" ? "stable-progress" : "uncertain");
  });

  it("keeps the furthest word firmly followed, and no guess", () => {
    expect(after(turn(), position(1), position(3), position(2)).heardThroughWordIndex).toBe(3);
    expect(after(turn(), position(4, "acquiring"))).toMatchObject({ heardThroughWordIndex: 0, recognitionState: "tentative" });
    expect(after(turn(), position(2), position(4, "lost"))).toMatchObject({ heardThroughWordIndex: 2, recognitionState: "uncertain" });
  });

  it("ignores another ayah, and words before the tutor's place", () => {
    expect(after(turn(), position(4, "locked", 3), checker("confirmed", "wrong_word", 1, "x", 3))).toEqual(turn());
    expect(after(turn({ fromWord: 3 }), checker("confirmed", "omitted_word", 2)).findings).toEqual([]);
  });

  it("keeps letter and tajweed remarks apart from findings, and drops ones it cannot place", () => {
    const result = after(turn(), position(4), checker("confirmed", "qalqalah", 3, "a"), checker("uncertain", "consonant_qaf_kaf", 2, "b"),
      checker("suspected", "ghunna", 1, "c"), checker("confirmed", "a_new_check", 1, "d"));
    expect(result).toMatchObject({ findings: [], recognitionState: "stable-progress" });
    expect(result.ruleNotes).toEqual([
      { id: "a", rule: "qalqalah", detail: null, wordIndex: 3, state: "confirmed", atMs: 900, wordsLater: 1 },
      { id: "b", rule: "makhraj", detail: "ق/ك", wordIndex: 2, state: "uncertain", atMs: 900, wordsLater: 2 },
    ]);
  });

  it("withdraws a remark that is taken back, and ignores words before the tutor's place", () => {
    expect(after(turn(), checker("confirmed", "ghunna"), checker("resolved", "ghunna")).ruleNotes).toEqual([]);
    expect(after(turn({ fromWord: 3 }), checker("confirmed", "ghunna", 2)).ruleNotes).toEqual([]);
  });

  it.each([5, null])("says nothing about an ayah whose words it numbers differently (%s)", (tilawaWords) => {
    const start = turn({ tilawaWords });
    expect(start.abstained).toBe("word-count-differs");
    expect(after(start, position(4), checker("confirmed"))).toBe(start);
  });
});

describe("word numbers", () => {
  it("counts words as the tutor's server does", () => {
    for (const ayah of ["ذَٰلِكَ ٱلْكِتَـٰبُ لَا رَيْبَ ۛ فِيهِ ۛ هُدًى لِّلْمُتَّقِينَ", "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ", "الٓمٓ", ""]) {
      expect(countQuranWords(ayah)).toBe(tokenizeArabic(ayah).length);
    }
  });

  it.each([
    [2, 181, 3, 14],
    [8, 6, 4, 12],
    [13, 37, 8, 20],
    [37, 130, 3, 4],
  ])("maps %i:%i to Quran.com's word list, where words %i and the next are one", (surah, ayah, joined, total) => {
    const mapped = Array.from({ length: total }, (_, index) => quranComWordPosition(surah, ayah, index + 1));
    expect(mapped[joined - 1]).toBe(joined);
    expect(mapped[joined]).toBe(joined);
    expect(mapped[total - 1]).toBe(total - 1);
    expect(new Set(mapped).size).toBe(total - 1);
  });

  it("leaves every other ayah's numbers alone", () => {
    expect(quranComWordPosition(1, 2, 4)).toBe(4);
  });
});
