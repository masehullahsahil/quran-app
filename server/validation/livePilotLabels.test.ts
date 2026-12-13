import { describe, expect, it } from "vitest";
import { LIVE_PILOT_LABELS_SCHEMA, parseLivePilotLabels } from "./livePilotLabels";

const RUN_ID = "run_aaaaaaaaaaaaaaaaaaaaaaaa";
const ARABIC = "رَبِّ";

function label(overrides: Record<string, unknown> = {}) {
  return {
    labelId: "lbl-1",
    sampleId: "step-01",
    attemptId: "turn-1",
    truth: "omission",
    wordIndex: 3,
    labelSource: "scripted-protocol",
    asOf: { boundary: "turn-end" },
    expectedPosition: { surah: 1, ayah: 2, wordIndex: 3 },
    ...overrides,
  };
}

function file(labels: unknown[], overrides: Record<string, unknown> = {}) {
  return { schema: LIVE_PILOT_LABELS_SCHEMA, runId: RUN_ID, labels, ...overrides };
}

function parsed(labels: unknown[]) {
  const result = parseLivePilotLabels(file(labels), RUN_ID);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("label file", () => {
  it("accepts every truth, both boundaries and every independent source", () => {
    const value = parsed([
      label(),
      label({ labelId: "lbl-2", sampleId: "step-02", attemptId: "turn-2", truth: "correct", wordIndex: undefined, labelSource: "live-observer" }),
      label({ labelId: "lbl-3", sampleId: "step-03", attemptId: "turn-3", truth: "uncertain-other", wordIndex: null, labelSource: "post-session-review" }),
      label({ labelId: "lbl-4", sampleId: "step-04", attemptId: "turn-3", truth: "uncertain-other", wordIndex: 4, asOf: { boundary: "chunk", sequence: 2 } }),
    ]);
    expect(value.rejected).toEqual([]);
    expect(value.labels.map((entry) => [entry.truth, entry.wordIndex, entry.asOf])).toEqual([
      ["omission", 3, { boundary: "turn-end" }],
      ["correct", null, { boundary: "turn-end" }],
      ["uncertain-other", null, { boundary: "turn-end" }],
      ["uncertain-other", 4, { boundary: "chunk", sequence: 2 }],
    ]);
  });

  it.each([
    [{ schema: "something-else" }, "wrong-schema"],
    [{ runId: "run_not-hex" }, "invalid-run-id"],
    [{ runId: "run_bbbbbbbbbbbbbbbbbbbbbbbb" }, "run-id-mismatch"],
    [{ labels: {} }, "labels-not-an-array"],
    [{ notes: "free text" }, "unknown-field"],
  ])("rejects a file with %o as %s", (overrides, error) => {
    expect(parseLivePilotLabels(file([label()], overrides), RUN_ID)).toEqual({ ok: false, error });
  });

  it("rejects a non-object file", () => {
    expect(parseLivePilotLabels(null)).toEqual({ ok: false, error: "not-an-object" });
    expect(parseLivePilotLabels([label()])).toEqual({ ok: false, error: "not-an-object" });
  });
});

describe("label allowlist", () => {
  it.each([
    [label({ wordIndex: undefined }), "word-index-required", "wordIndex"],
    [label({ truth: "correct", wordIndex: 2 }), "word-index-forbidden", "wordIndex"],
    [label({ wordIndex: 0 }), "invalid-integer", "wordIndex"],
    [label({ wordIndex: 2.5 }), "invalid-integer", "wordIndex"],
    [label({ attemptId: "turn with spaces" }), "invalid-token", "attemptId"],
    [label({ sampleId: ARABIC }), "invalid-token", "sampleId"],
    [label({ truth: "mispronounced" }), "invalid-enum", "truth"],
    [label({ labelSource: "server" }), "invalid-enum", "labelSource"],
    [label({ asOf: { boundary: "chunk" } }), "invalid-as-of", "asOf"],
    [label({ asOf: { boundary: "turn-end", sequence: 3 } }), "invalid-as-of", "asOf"],
    [label({ asOf: { boundary: "chunk", sequence: 0 } }), "invalid-as-of", "asOf"],
    [label({ expectedPosition: { surah: 115, ayah: 1, wordIndex: 1 } }), "invalid-position", "expectedPosition"],
    [label({ expectedPosition: { surah: 1, ayah: 2, wordIndex: 3, text: ARABIC } }), "invalid-position", "expectedPosition"],
    [label({ expectedPosition: undefined }), "missing-field", "expectedPosition"],
  ])("rejects %o (%s)", (raw, reason, field) => {
    const value = parsed([raw]);
    expect(value.labels).toEqual([]);
    expect(value.rejected).toEqual([{ index: 0, fields: expect.arrayContaining([field]), reasons: expect.arrayContaining([reason]) }]);
  });

  it("rejects any extra field and never echoes a value", () => {
    const value = parsed([
      label({
        transcript: "alhamdu lillahi",
        targetArabic: ARABIC,
        audioBase64: "UklGRg==",
        audioHash: "sha256:abc",
        labelerName: "Someone",
        [ARABIC]: 1,
      }),
    ]);
    expect(value.labels).toEqual([]);
    expect(value.rejected[0].reasons).toEqual(["unknown-field"]);
    expect(value.rejected[0].fields).toEqual(
      expect.arrayContaining(["transcript", "targetArabic", "audioBase64", "audioHash", "labelerName", "(unnamed)"]),
    );
    const serialised = JSON.stringify(value);
    for (const leaked of ["alhamdu", ARABIC, "UklGRg", "sha256", "Someone"]) expect(serialised).not.toContain(leaked);
  });

  it("keeps the valid labels when one is rejected, and rejects duplicates", () => {
    const value = parsed([
      label(),
      "not an object",
      label({ labelId: "lbl-1", sampleId: "step-02", attemptId: "turn-2" }),
      label({ labelId: "lbl-3", sampleId: "step-03" }),
      label({ labelId: "lbl-4", sampleId: "step-01", attemptId: "turn-4" }),
      label({ labelId: "lbl-5", sampleId: "step-05", asOf: { boundary: "chunk", sequence: 1 } }),
    ]);
    expect(value.labels.map((entry) => entry.labelId)).toEqual(["lbl-1", "lbl-5"]);
    expect(value.rejected.map((entry) => [entry.index, entry.reasons])).toEqual([
      [1, ["not-an-object"]],
      [2, ["duplicate-label-id"]],
      [3, ["duplicate-sample"]],
      [4, ["duplicate-sample"]],
    ]);
  });
});
