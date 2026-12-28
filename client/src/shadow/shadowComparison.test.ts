import { describe, expect, it } from "vitest";
import {
  agreement,
  currentVerdict,
  NO_VERDICT,
  PLANNED_TAKES,
  scoreTakes,
  tilawaVerdict,
  type ShadowRow,
  type ShadowVerdict,
} from "./shadowComparison";
import { startShadowTurn } from "./tilawaAdapter";

const completed: ShadowVerdict = { kind: "completed", wordIndex: null, mistake: null, atMs: 1 };
const missing = (wordIndex: number): ShadowVerdict => ({ kind: "mistake", wordIndex, mistake: "missing", atMs: 1 });
const row = (patch: Partial<ShadowRow>): ShadowRow => ({
  turnId: "t", surah: 1, ayah: 2, totalWords: 4, current: completed, tilawa: completed,
  abstained: false, rules: null, computeRatio: 0.2, plan: null, ...patch,
});

describe("one turn, both answers", () => {
  it("reads the tutor's own reasons", () => {
    const read = (reason: string, patch = {}) =>
      currentVerdict({ reason, expectedWordIndex: 3, correctionFocus: null, ...patch } as Parameters<typeof currentVerdict>[0], 5);
    expect(read("ayah_completed").kind).toBe("completed");
    expect(read("partial_progress")).toMatchObject({ kind: "unfinished", wordIndex: 3 });
    expect(read("mistake_to_correct", { correctionFocus: { wordIndex: 2, expectedArabic: "", kind: "review" } }))
      .toMatchObject({ kind: "mistake", wordIndex: 2, mistake: "wrong" });
    expect(read("noisy_transcript").kind).toBe("uncertain");
  });

  it("reads Tilawa's turn, earliest mistake first", () => {
    const turn = startShadowTurn({ surah: 1, ayah: 2, totalWords: 4, fromWord: 1, tilawaWords: 4 });
    expect(tilawaVerdict(turn, 9).kind).toBe("uncertain");
    expect(tilawaVerdict({ ...turn, heardThroughWordIndex: 2 }, 9)).toMatchObject({ kind: "unfinished", wordIndex: 3 });
    expect(tilawaVerdict({ ...turn, heardThroughWordIndex: 4 }, 9).kind).toBe("completed");
    expect(tilawaVerdict({ ...turn, heardThroughWordIndex: 4, findings: [
      { id: "b", mistake: "wrong", wordIndex: 4, atMs: 3 }, { id: "a", mistake: "missing", wordIndex: 2, atMs: 4 },
    ] }, 9)).toEqual({ kind: "mistake", wordIndex: 2, mistake: "missing", atMs: 4 });
    expect(tilawaVerdict({ ...turn, abstained: "word-count-differs" }, 9)).toEqual(NO_VERDICT);
  });

  it("says who found what", () => {
    expect(agreement(row({}))).toBe("same");
    expect(agreement(row({ tilawa: missing(3) }))).toBe("only-tilawa");
    expect(agreement(row({ current: missing(3) }))).toBe("only-current");
    expect(agreement(row({ current: missing(3), tilawa: missing(2) }))).toBe("different-word");
    expect(agreement(row({ tilawa: NO_VERDICT }))).toBe("not-compared");
  });
});

describe("the marked takes", () => {
  const clean = (patch: Partial<ShadowRow> = {}) => row({ plan: { kind: "clean" }, ...patch });
  const planted = (patch: Partial<ShadowRow> = {}) =>
    row({ plan: { kind: "planted", wordIndex: 3 }, current: missing(3), tilawa: missing(3), ...patch });
  const takes = (last: ShadowRow) => [...Array(8).fill(clean()), ...Array(PLANNED_TAKES - 9).fill(planted()), last];

  it("gives no result until all of them are in", () => {
    expect(scoreTakes(takes(planted()).slice(1)).passes).toBeNull();
    expect(scoreTakes(Array(20).fill(clean())).passes).toBeNull();
  });

  it("passes when nothing clean was corrected and as many mistakes were caught", () => {
    expect(scoreTakes(takes(planted())).passes).toBe(true);
    expect(scoreTakes(takes(planted({ current: completed }))).passes).toBe(true);
  });

  it("fails on one false correction, or on catching fewer", () => {
    expect(scoreTakes(takes(clean({ tilawa: missing(2) }))).passes).toBe(false);
    expect(scoreTakes(takes(planted({ tilawa: completed }))).passes).toBe(false);
    // Naming the wrong word is not catching it.
    expect(scoreTakes(takes(planted({ tilawa: missing(2) }))).passes).toBe(false);
  });

  /* Phone takes, 26 Dec: every skip was marked at word 1, so none was caught, and it said "pass". */
  it("never passes when no planted mistake was caught", () => {
    const missed = [...Array(12).fill(clean()), ...Array(8).fill(planted({ plan: { kind: "planted", wordIndex: 1 } }))];
    expect(scoreTakes(missed)).toMatchObject({ planted: 8, tilawaCaught: 0, currentCaught: 0, passes: false });
  });

  it("does not score a planted take until it says which word, and that word is in the ayah", () => {
    const at = (wordIndex: number | null) => planted({ plan: { kind: "planted", wordIndex } });
    const score = scoreTakes([...Array(12).fill(clean()), ...Array(4).fill(at(null)), at(5)]);
    expect(score).toMatchObject({ clean: 12, planted: 0, needsWord: 5, passes: null });
    expect(scoreTakes([at(3)])).toMatchObject({ planted: 1, needsWord: 0, tilawaCaught: 1 });
  });

  it("scores the phone takes of 26 Dec as they happened: Tilawa 8 of 8, tutor 4 of 8", () => {
    // Ayah, word left out, words in the ayah, and whether the tutor named it.
    const skips: [number, number, number, boolean][] = [
      [10, 7, 12, true], [11, 8, 11, true], [12, 5, 7, true], [13, 10, 19, false],
      [14, 9, 16, true], [15, 3, 7, false], [16, 6, 11, false], [17, 14, 18, false],
    ];
    const taken = skips.map(([ayah, wordIndex, totalWords, named]) => planted({
      surah: 2, ayah, totalWords, plan: { kind: "planted", wordIndex },
      tilawa: missing(wordIndex), current: named ? missing(wordIndex) : completed,
    }));
    expect(scoreTakes([...Array(12).fill(clean()), ...taken])).toEqual({
      clean: 12, planted: 8, tilawaFalse: 0, currentFalse: 0, tilawaCaught: 8, currentCaught: 4, needsWord: 0, passes: true,
    });
  });

  it("leaves out unmarked takes and those only one side answered", () => {
    expect(scoreTakes([row({}), clean({ tilawa: NO_VERDICT })])).toMatchObject({ clean: 0, planted: 0 });
  });
});
