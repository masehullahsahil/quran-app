/**
 * Live word-position pilot instrumentation, Slice 1: per-request stage timing
 * for `recitation.ingestLiveAudio` during an active staff validation run.
 *
 * OBSERVATION ONLY. A timer exists only on the validation attempt scope that
 * the observation middleware creates for an active staff run, so every helper
 * here is a no-op for ordinary learner requests. Nothing here changes Quran
 * matching, alignment, advancement, correction thresholds, trusted-audio
 * policy, or what the response contains.
 *
 * What is recorded (one `live.stage-timing` ledger event per request):
 * - Route-specific stages. The interim route runs transcription then the live
 *   tracker; the finalized route runs transcription and the acoustic evaluator
 *   IN PARALLEL, then alignment. Each stage carries its own start offset and
 *   duration from the moment the request was received, so overlapping stages
 *   stay distinguishable instead of being summed into a serial chain.
 * - Same-clock (server monotonic) durations, rounded to whole milliseconds and
 *   bounded: a value outside [0, MAX_STAGE_DURATION_MS] becomes null.
 * - The client's own capture start/end timestamps (client clock), and
 *   cross-clock ESTIMATES (server wall clock minus client capture end):
 *   capture-end-to-server-receipt and capture-end-to-decision. These are never
 *   clamped: a negative or implausibly large value becomes null with a
 *   clock-quality reason, because a silent zero would read as a real latency.
 *
 * Privacy: numbers, closed enums and token-shaped identifiers only. No audio,
 * transcript, Quran text, secrets or learner identity can enter a stage
 * record — every field is built here from typed numbers and fixed strings.
 */
import { performance } from "node:perf_hooks";

export const LIVE_STAGE_TIMING_SCHEMA = "quran.validation.live-stages.v1" as const;

/** The fixed, bounded stage set. Every event carries every key. */
export const LIVE_STAGE_NAMES = [
  "requestReceived",
  "transcription",
  "tracker",
  "alignment",
  "evaluator",
  "decision",
  "commit",
  "response",
] as const;
export type LiveStageName = (typeof LIVE_STAGE_NAMES)[number];

/**
 * Stage outcomes. `not-run` means the stage never started on this route or
 * request; `interrupted` means it started but the request ended (threw or
 * returned) before the stage reported completion.
 */
export const LIVE_STAGE_OUTCOMES = [
  "succeeded",
  "failed",
  "unavailable",
  "abstained",
  "not-configured",
  "rejected",
  "stale",
  "not-run",
  "interrupted",
] as const;
export type LiveStageOutcome = (typeof LIVE_STAGE_OUTCOMES)[number];

export type LiveStageRoute = "live-interim" | "live-final";

/** Same-clock durations above this are not plausible for one request. */
export const MAX_STAGE_DURATION_MS = 10 * 60_000;
/** Client capture spans above this are not plausible for one live chunk. */
export const MAX_CAPTURE_DURATION_MS = 10 * 60_000;
/**
 * Cross-clock estimates above this are treated as clock disagreement, not
 * latency. Deliberately generous: a real slow network still fits.
 */
export const MAX_PLAUSIBLE_CROSS_CLOCK_MS = 2 * 60_000;

export type LiveStageClock = {
  /** Monotonic milliseconds (same-clock durations). */
  mono: () => number;
  /** Server wall clock, epoch milliseconds (cross-clock estimates). */
  epoch: () => number;
};

const DEFAULT_CLOCK: LiveStageClock = { mono: () => performance.now(), epoch: () => Date.now() };

type StageMark = {
  startMono: number;
  endMono: number | null;
  outcome: LiveStageOutcome | null;
  errorCode: string | null;
};

export type LiveStageTimer = {
  route: LiveStageRoute;
  clock: LiveStageClock;
  receivedMono: number;
  receivedEpochMs: number;
  captureStartedAtMs: number | null;
  captureEndedAtMs: number | null;
  marks: Partial<Record<LiveStageName, StageMark>>;
};

function finiteNonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;

function safeToken(value: unknown): string | null {
  return typeof value === "string" && SAFE_TOKEN.test(value) ? value : null;
}

/**
 * Creates the timer for one observed live request. The route comes from the
 * raw `turnComplete` flag: only a completed turn reaches the finalized path.
 * Capture timestamps are copied only when they are non-negative safe integers.
 */
export function createLiveStageTimer(rawInput: unknown, clock: LiveStageClock = DEFAULT_CLOCK): LiveStageTimer {
  const input = asRecord(rawInput);
  const timer: LiveStageTimer = {
    route: input?.turnComplete === true ? "live-final" : "live-interim",
    clock,
    receivedMono: clock.mono(),
    receivedEpochMs: clock.epoch(),
    captureStartedAtMs: finiteNonNegativeInteger(input?.captureStartedAtMs),
    captureEndedAtMs: finiteNonNegativeInteger(input?.captureEndedAtMs),
    marks: {},
  };
  timer.marks.requestReceived = {
    startMono: timer.receivedMono,
    endMono: timer.receivedMono,
    outcome: "succeeded",
    errorCode: null,
  };
  return timer;
}

/** Starts a stage. No-op without a timer; a stage is started at most once. */
export function beginLiveStage(timer: LiveStageTimer | undefined, name: LiveStageName): void {
  if (!timer || timer.marks[name]) return;
  timer.marks[name] = { startMono: timer.clock.mono(), endMono: null, outcome: null, errorCode: null };
}

/**
 * Completes a stage. No-op without a timer or for a stage that never started
 * or already completed. `errorCode` is kept only when token-shaped.
 */
export function endLiveStage(
  timer: LiveStageTimer | undefined,
  name: LiveStageName,
  outcome: LiveStageOutcome,
  errorCode?: string | null,
): void {
  const mark = timer?.marks[name];
  if (!timer || !mark || mark.endMono !== null) return;
  mark.endMono = timer.clock.mono();
  mark.outcome = outcome;
  mark.errorCode = safeToken(errorCode);
}

/** Maps an acoustic review status onto the evaluator stage outcome. */
export function evaluatorStageOutcome(status: unknown): LiveStageOutcome {
  if (status === "available") return "succeeded";
  if (status === "abstained") return "abstained";
  if (status === "not_configured") return "not-configured";
  return "unavailable";
}

export type LiveStageRecord = {
  outcome: LiveStageOutcome;
  /** Offset from request receipt (server monotonic), or null if not run. */
  startOffsetMs: number | null;
  /** Stage duration (server monotonic), or null if not run/interrupted/out of bounds. */
  durationMs: number | null;
  errorCode?: string;
};

export type ClockQualityReason =
  | "missing-client-capture-time"
  | "negative-skew"
  | "implausible-delay";

export type CrossClockEstimate = {
  /** Server wall clock minus client capture end; null when not trustworthy. */
  ms: number | null;
  quality: "estimated" | "unavailable";
  reason: ClockQualityReason | null;
};

/**
 * Server wall clock minus client capture end. Two different clocks: this is
 * an estimate. Never clamped — a negative value means the clocks disagree
 * (or the client clock is ahead), and a huge value means the same; both
 * become null with the reason, never zero.
 */
export function crossClockEstimate(serverEpochMs: number, captureEndedAtMs: number | null): CrossClockEstimate {
  if (captureEndedAtMs === null || !Number.isFinite(serverEpochMs)) {
    return { ms: null, quality: "unavailable", reason: "missing-client-capture-time" };
  }
  const delta = Math.round(serverEpochMs - captureEndedAtMs);
  if (delta < 0) return { ms: null, quality: "unavailable", reason: "negative-skew" };
  if (delta > MAX_PLAUSIBLE_CROSS_CLOCK_MS) return { ms: null, quality: "unavailable", reason: "implausible-delay" };
  return { ms: delta, quality: "estimated", reason: null };
}

export type ClientCaptureTiming = {
  /** Client clock; copied verbatim when a non-negative safe integer. */
  captureStartedAtMs: number | null;
  captureEndedAtMs: number | null;
  /** Same (client) clock span; null when missing, negative or implausible. */
  captureDurationMs: number | null;
  captureDurationReason: "missing-client-capture-time" | "negative-duration" | "implausible-duration" | null;
};

export function clientCaptureTiming(
  captureStartedAtMs: number | null,
  captureEndedAtMs: number | null,
): ClientCaptureTiming {
  const base = { captureStartedAtMs, captureEndedAtMs };
  if (captureStartedAtMs === null || captureEndedAtMs === null) {
    return { ...base, captureDurationMs: null, captureDurationReason: "missing-client-capture-time" };
  }
  const span = captureEndedAtMs - captureStartedAtMs;
  if (span < 0) return { ...base, captureDurationMs: null, captureDurationReason: "negative-duration" };
  if (span > MAX_CAPTURE_DURATION_MS) {
    return { ...base, captureDurationMs: null, captureDurationReason: "implausible-duration" };
  }
  return { ...base, captureDurationMs: span, captureDurationReason: null };
}

function boundedDuration(ms: number): number | null {
  if (!Number.isFinite(ms)) return null;
  const rounded = Math.round(ms);
  return rounded >= 0 && rounded <= MAX_STAGE_DURATION_MS ? rounded : null;
}

export type LiveStageTimingDetails = {
  schema: typeof LIVE_STAGE_TIMING_SCHEMA;
  route: LiveStageRoute;
  /** The acknowledgement status, or "failed" when the procedure threw. */
  outcome: string;
  errorCode?: string;
  stages: Record<LiveStageName, LiveStageRecord>;
  clientCapture: ClientCaptureTiming;
  /** Server wall-clock receipt and decision instants (epoch ms, server clock). */
  serverReceivedAtMs: number;
  serverDecidedAtMs: number;
  /** Same-clock (server) total from receipt to decision. */
  serverTotalMs: number | null;
  captureEndToServer: CrossClockEstimate;
  captureEndToDecision: CrossClockEstimate;
};

/**
 * Closes the timer at the response/decision instant and returns the bounded,
 * privacy-safe record. Stages that started but never completed become
 * `interrupted` with a null duration.
 */
export function finalizeLiveStages(
  timer: LiveStageTimer,
  result: { outcome: string; responseOutcome: LiveStageOutcome; errorCode?: string | null },
): LiveStageTimingDetails {
  const decidedMono = timer.clock.mono();
  const decidedEpochMs = timer.clock.epoch();
  if (!timer.marks.response) {
    timer.marks.response = { startMono: timer.receivedMono, endMono: decidedMono, outcome: result.responseOutcome, errorCode: null };
  }
  const stages = {} as Record<LiveStageName, LiveStageRecord>;
  for (const name of LIVE_STAGE_NAMES) {
    const mark = timer.marks[name];
    if (!mark) {
      stages[name] = { outcome: "not-run", startOffsetMs: null, durationMs: null };
      continue;
    }
    const record: LiveStageRecord = {
      outcome: mark.outcome ?? "interrupted",
      startOffsetMs: boundedDuration(mark.startMono - timer.receivedMono),
      durationMs: mark.endMono === null ? null : boundedDuration(mark.endMono - mark.startMono),
    };
    if (mark.errorCode) record.errorCode = mark.errorCode;
    stages[name] = record;
  }
  const errorCode = safeToken(result.errorCode);
  return {
    schema: LIVE_STAGE_TIMING_SCHEMA,
    route: timer.route,
    outcome: safeToken(result.outcome) ?? "unknown",
    ...(errorCode ? { errorCode } : {}),
    stages,
    clientCapture: clientCaptureTiming(timer.captureStartedAtMs, timer.captureEndedAtMs),
    serverReceivedAtMs: timer.receivedEpochMs,
    serverDecidedAtMs: decidedEpochMs,
    serverTotalMs: boundedDuration(decidedMono - timer.receivedMono),
    captureEndToServer: crossClockEstimate(timer.receivedEpochMs, timer.captureEndedAtMs),
    captureEndToDecision: crossClockEstimate(decidedEpochMs, timer.captureEndedAtMs),
  };
}
