/**
 * Independent ground-truth labels for the live word-position pilot (Slice 3).
 *
 * STAFF-ONLY, REPORT-ONLY. A label is a staff member's independent judgement
 * of one sample — one capture turn of a validation run — made from the pilot
 * protocol or by observing the session, never read back from the server. It
 * says whether the learner omitted a word, at which word, as of which point in
 * the turn, and where the server's held position should have been at that
 * point. Labels feed `livePilotReport.ts` offline; nothing in the app, the
 * router, or a learner response ever reads them.
 *
 * Strict runtime allowlist. A label may carry only the typed fields below:
 * token-shaped identifiers, closed enums and integers. Any other key — a note,
 * a transcript, the Quran text of the word, audio, a hash, a name — rejects
 * the label, and the rejection names the field and a reason code only, never
 * the value, so a mistaken file cannot leak through the report either.
 */
import { isRunId } from "./validationRun";

export const LIVE_PILOT_LABELS_SCHEMA = "quran.validation.live-labels.v1" as const;

/** What the learner actually did in the sample, by independent judgement. */
export const LIVE_PILOT_TRUTHS = ["correct", "omission", "uncertain-other"] as const;
export type LivePilotTruth = (typeof LIVE_PILOT_TRUTHS)[number];

/**
 * Where the judgement came from. All are independent of the server: there is
 * deliberately no "server" source.
 *
 * - `scripted-protocol`: the reciter followed a script that planned the
 *   omission (or planned none).
 * - `live-observer`: a qualified staff listener judged it in the room.
 * - `post-session-review`: staff judged it afterwards from their own notes of
 *   the session (the app records no learner audio to review).
 */
export const LIVE_PILOT_LABEL_SOURCES = ["scripted-protocol", "live-observer", "post-session-review"] as const;
export type LivePilotLabelSource = (typeof LIVE_PILOT_LABEL_SOURCES)[number];

/**
 * The sample boundary the label is true as of.
 *
 * - `turn-end`: the whole capture turn.
 * - `chunk`: up to and including the live chunk with this stream sequence;
 *   server and client evidence after it is ignored for this label.
 */
export type LivePilotAsOf =
  | { boundary: "turn-end" }
  | { boundary: "chunk"; sequence: number };

export type LivePilotPosition = { surah: number; ayah: number; wordIndex: number };

export type LivePilotLabel = {
  /** The staff label's own ID. */
  labelId: string;
  /** The staff sample ID (protocol step), unique within the file. */
  sampleId: string;
  /** The capture turn ID — the join key with the server ledger and client log. */
  attemptId: string;
  truth: LivePilotTruth;
  /** 1-based word index of the omitted word. Required for `omission`, forbidden for `correct`. */
  wordIndex: number | null;
  labelSource: LivePilotLabelSource;
  asOf: LivePilotAsOf;
  /** Where the server's held position should be at the as-of point. */
  expectedPosition: LivePilotPosition;
};

export type LivePilotLabelRejectReason =
  | "not-an-object"
  | "unknown-field"
  | "missing-field"
  | "invalid-token"
  | "invalid-enum"
  | "invalid-integer"
  | "word-index-required"
  | "word-index-forbidden"
  | "invalid-as-of"
  | "invalid-position"
  | "duplicate-label-id"
  | "duplicate-sample";

export type LivePilotLabelRejection = {
  /** Position in the input `labels` array. */
  index: number;
  /** Field names only (never values). */
  fields: string[];
  reasons: LivePilotLabelRejectReason[];
};

export type LivePilotFileError =
  | "not-an-object"
  | "wrong-schema"
  | "invalid-run-id"
  | "run-id-mismatch"
  | "labels-not-an-array"
  | "unknown-field";

export type LivePilotLabelSet = {
  schema: typeof LIVE_PILOT_LABELS_SCHEMA;
  runId: string;
  labels: LivePilotLabel[];
  rejected: LivePilotLabelRejection[];
};

export type LivePilotLabelParse =
  | { ok: true; value: LivePilotLabelSet }
  | { ok: false; error: LivePilotFileError };

/** The attempt-ID rule used across the ledger for client-supplied IDs. */
const TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;
const LABEL_FIELDS = new Set([
  "labelId",
  "sampleId",
  "attemptId",
  "truth",
  "wordIndex",
  "labelSource",
  "asOf",
  "expectedPosition",
]);
const FILE_FIELDS = new Set(["schema", "runId", "labels"]);
const AS_OF_FIELDS = new Set(["boundary", "sequence"]);
const POSITION_FIELDS = new Set(["surah", "ayah", "wordIndex"]);

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

function isToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN.test(value);
}

function isIntAtLeast(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function parsePosition(value: unknown): LivePilotPosition | null {
  const record = asRecord(value);
  if (!record || Object.keys(record).some((key) => !POSITION_FIELDS.has(key))) return null;
  const { surah, ayah, wordIndex } = record;
  if (!isIntAtLeast(surah, 1) || surah > 114) return null;
  if (!isIntAtLeast(ayah, 1) || ayah > 286) return null;
  if (!isIntAtLeast(wordIndex, 1) || wordIndex > 200) return null;
  return { surah, ayah, wordIndex };
}

function parseAsOf(value: unknown): LivePilotAsOf | null {
  const record = asRecord(value);
  if (!record || Object.keys(record).some((key) => !AS_OF_FIELDS.has(key))) return null;
  if (record.boundary === "turn-end") return record.sequence !== undefined ? null : { boundary: "turn-end" };
  if (record.boundary === "chunk" && isIntAtLeast(record.sequence, 1)) {
    return { boundary: "chunk", sequence: record.sequence };
  }
  return null;
}

type LabelResult = { label: LivePilotLabel } | { fields: string[]; reasons: LivePilotLabelRejectReason[] };

function parseLabel(raw: unknown): LabelResult {
  const record = asRecord(raw);
  if (!record) return { fields: [], reasons: ["not-an-object"] };
  const fields = new Set<string>();
  const reasons = new Set<LivePilotLabelRejectReason>();
  const fail = (field: string, reason: LivePilotLabelRejectReason) => {
    // Field names are reported only if they are themselves token-shaped, so a
    // key carrying text cannot travel into the report either.
    fields.add(TOKEN.test(field) ? field : "(unnamed)");
    reasons.add(reason);
  };

  const has = (key: string) => record[key] !== undefined;
  for (const key of Object.keys(record)) {
    if (!LABEL_FIELDS.has(key)) fail(key, "unknown-field");
  }
  for (const key of ["labelId", "sampleId", "attemptId", "truth", "labelSource", "asOf", "expectedPosition"]) {
    if (!has(key)) fail(key, "missing-field");
  }
  for (const key of ["labelId", "sampleId", "attemptId"] as const) {
    if (has(key) && !isToken(record[key])) fail(key, "invalid-token");
  }
  const truth = oneOf(record.truth, LIVE_PILOT_TRUTHS);
  if (has("truth") && !truth) fail("truth", "invalid-enum");
  const labelSource = oneOf(record.labelSource, LIVE_PILOT_LABEL_SOURCES);
  if (has("labelSource") && !labelSource) fail("labelSource", "invalid-enum");

  const hasWordIndex = record.wordIndex !== undefined && record.wordIndex !== null;
  let wordIndex: number | null = null;
  if (hasWordIndex) {
    if (isIntAtLeast(record.wordIndex, 1) && record.wordIndex <= 200) wordIndex = record.wordIndex;
    else fail("wordIndex", "invalid-integer");
  }
  if (truth === "omission" && !hasWordIndex) fail("wordIndex", "word-index-required");
  if (truth === "correct" && hasWordIndex) fail("wordIndex", "word-index-forbidden");

  const asOf = parseAsOf(record.asOf);
  if (has("asOf") && !asOf) fail("asOf", "invalid-as-of");
  const expectedPosition = parsePosition(record.expectedPosition);
  if (has("expectedPosition") && !expectedPosition) fail("expectedPosition", "invalid-position");

  if (reasons.size > 0 || !truth || !labelSource || !asOf || !expectedPosition) {
    return { fields: Array.from(fields), reasons: Array.from(reasons) };
  }
  return {
    label: {
      labelId: record.labelId as string,
      sampleId: record.sampleId as string,
      attemptId: record.attemptId as string,
      truth,
      wordIndex,
      labelSource,
      asOf,
      expectedPosition,
    },
  };
}

/**
 * Validates a staff label file. The file is rejected outright when it is not
 * this schema, names a malformed run, or (when `expectedRunId` is given)
 * names a different run than the evidence it will be joined to. Individual
 * labels that break the allowlist are rejected one by one and listed, so one
 * typo does not discard a session's labels; a later label repeating a label
 * ID or a sample (same attempt and as-of point) is rejected as a duplicate.
 */
export function parseLivePilotLabels(input: unknown, expectedRunId?: string): LivePilotLabelParse {
  const file = asRecord(input);
  if (!file) return { ok: false, error: "not-an-object" };
  if (file.schema !== LIVE_PILOT_LABELS_SCHEMA) return { ok: false, error: "wrong-schema" };
  if (Object.keys(file).some((key) => !FILE_FIELDS.has(key))) return { ok: false, error: "unknown-field" };
  if (typeof file.runId !== "string" || !isRunId(file.runId)) return { ok: false, error: "invalid-run-id" };
  if (expectedRunId !== undefined && file.runId !== expectedRunId) return { ok: false, error: "run-id-mismatch" };
  if (!Array.isArray(file.labels)) return { ok: false, error: "labels-not-an-array" };

  const labels: LivePilotLabel[] = [];
  const rejected: LivePilotLabelRejection[] = [];
  const labelIds = new Set<string>();
  const samples = new Set<string>();
  const sampleIds = new Set<string>();
  file.labels.forEach((raw, index) => {
    const result = parseLabel(raw);
    if (!("label" in result)) {
      rejected.push({ index, fields: result.fields, reasons: result.reasons });
      return;
    }
    const { label } = result;
    const sampleKey = `${label.attemptId}#${label.asOf.boundary === "chunk" ? label.asOf.sequence : "end"}`;
    if (labelIds.has(label.labelId)) {
      rejected.push({ index, fields: ["labelId"], reasons: ["duplicate-label-id"] });
      return;
    }
    if (samples.has(sampleKey) || sampleIds.has(label.sampleId)) {
      rejected.push({ index, fields: ["sampleId", "attemptId", "asOf"], reasons: ["duplicate-sample"] });
      return;
    }
    labelIds.add(label.labelId);
    samples.add(sampleKey);
    sampleIds.add(label.sampleId);
    labels.push(label);
  });
  return { ok: true, value: { schema: LIVE_PILOT_LABELS_SCHEMA, runId: file.runId, labels, rejected } };
}
