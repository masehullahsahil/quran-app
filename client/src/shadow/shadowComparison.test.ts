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
  abstained: false, pronunciationNotes: 0, computeRatio: 0.2, plan: null, ...patch,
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

  it("leaves out unmarked takes and those only one side answered", () => {
    expect(scoreTakes([row({}), clean({ tilawa: NO_VERDICT })])).toMatchObject({ clean: 0, planted: 0 });
  });
});
