/**
 * Unit tests for live pilot Slice 1 stage timing: bounded durations,
 * route-specific overlapping stages, cross-clock estimates that never clamp,
 * acknowledgement context, failure recording, and privacy serialization.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  LIVE_STAGE_NAMES,
  MAX_PLAUSIBLE_CROSS_CLOCK_MS,
  MAX_STAGE_DURATION_MS,
  beginLiveStage,
  clientCaptureTiming,
  createLiveStageTimer,
  crossClockEstimate,
  endLiveStage,
  evaluatorStageOutcome,
  finalizeLiveStages,
  type LiveStageClock,
} from "./liveStageTiming";
import {
  activateValidationRun,
  createValidationAttemptScope,
  observeLiveRouterFailure,
  observeLiveRouterResult,
  resetValidationRunsForTests,
} from "./liveObservation";
import { createRunId } from "./validationRun";
import type { TrpcContext } from "../_core/context";

afterEach(() => resetValidationRunsForTests());

/** A controllable clock: mono and epoch advance together. */
function fakeClock(startEpoch = 1_800_000_000_000) {
  let mono = 0;
  const clock: LiveStageClock = { mono: () => mono, epoch: () => startEpoch + mono };
  return { clock, advance: (ms: number) => { mono += ms; } };
}

function ctxWith(headers: Record<string, string>): TrpcContext {
  return { req: { headers }, res: {}, user: null } as unknown as TrpcContext;
}

describe("crossClockEstimate", () => {
  it("returns an estimate for a plausible non-negative delta", () => {
    expect(crossClockEstimate(10_500, 10_000)).toEqual({ ms: 500, quality: "estimated", reason: null });
    expect(crossClockEstimate(10_000, 10_000)).toEqual({ ms: 0, quality: "estimated", reason: null });
  });

  it("turns a negative delta into null with a reason, never zero", () => {
    const estimate = crossClockEstimate(9_999, 10_000);
    expect(estimate).toEqual({ ms: null, quality: "unavailable", reason: "negative-skew" });
    expect(estimate.ms).not.toBe(0);
  });

  it("turns an implausibly large delta into null with a reason, never clamped", () => {
    const estimate = crossClockEstimate(10_000 + MAX_PLAUSIBLE_CROSS_CLOCK_MS + 1, 10_000);
    expect(estimate).toEqual({ ms: null, quality: "unavailable", reason: "implausible-delay" });
  });

  it("reports missing client capture time", () => {
    expect(crossClockEstimate(10_000, null)).toEqual({
      ms: null, quality: "unavailable", reason: "missing-client-capture-time",
    });
  });
});

describe("clientCaptureTiming", () => {
  it("copies client capture start and end and derives the same-clock span", () => {
    expect(clientCaptureTiming(1_000, 1_750)).toEqual({
      captureStartedAtMs: 1_000, captureEndedAtMs: 1_750, captureDurationMs: 750, captureDurationReason: null,
    });
  });

  it("nulls a negative or missing span with a reason", () => {
    expect(clientCaptureTiming(2_000, 1_000)).toMatchObject({ captureDurationMs: null, captureDurationReason: "negative-duration" });
    expect(clientCaptureTiming(null, 1_000)).toMatchObject({ captureDurationMs: null, captureDurationReason: "missing-client-capture-time" });
  });
});

describe("live stage timer", () => {
  it("keeps overlapping finalized stages separate (transcription ∥ evaluator)", () => {
    const { clock, advance } = fakeClock();
    const timer = createLiveStageTimer({ turnComplete: true, captureStartedAtMs: 0, captureEndedAtMs: 0 }, clock);
    expect(timer.route).toBe("live-final");
    advance(10);
    beginLiveStage(timer, "evaluator");
    beginLiveStage(timer, "transcription");
    advance(300);
    endLiveStage(timer, "transcription", "succeeded");
    advance(200);
    endLiveStage(timer, "evaluator", evaluatorStageOutcome("abstained"));
    beginLiveStage(timer, "alignment");
    advance(5);
    endLiveStage(timer, "alignment", "succeeded");
    advance(5);
    const details = finalizeLiveStages(timer, { outcome: "applied", responseOutcome: "succeeded" });

    expect(Object.keys(details.stages)).toEqual([...LIVE_STAGE_NAMES]);
    expect(details.stages.requestReceived).toEqual({ outcome: "succeeded", startOffsetMs: 0, durationMs: 0 });
    expect(details.stages.transcription).toEqual({ outcome: "succeeded", startOffsetMs: 10, durationMs: 300 });
    expect(details.stages.evaluator).toEqual({ outcome: "abstained", startOffsetMs: 10, durationMs: 500 });
    expect(details.stages.alignment).toEqual({ outcome: "succeeded", startOffsetMs: 510, durationMs: 5 });
    expect(details.stages.tracker).toEqual({ outcome: "not-run", startOffsetMs: null, durationMs: null });
    expect(details.stages.response).toEqual({ outcome: "succeeded", startOffsetMs: 0, durationMs: 520 });
    expect(details.serverTotalMs).toBe(520);
  });

  it("marks a started-but-unfinished stage interrupted and keeps the error code token-only", () => {
    const { clock, advance } = fakeClock();
    const timer = createLiveStageTimer({ turnComplete: false }, clock);
    expect(timer.route).toBe("live-interim");
    beginLiveStage(timer, "transcription");
    advance(50);
    const details = finalizeLiveStages(timer, {
      outcome: "failed", responseOutcome: "failed", errorCode: "ٱلْحَمْدُ secret prose",
    });
    expect(details.stages.transcription).toEqual({ outcome: "interrupted", startOffsetMs: 0, durationMs: null });
    expect(details).not.toHaveProperty("errorCode");
    expect(details.stages.response.outcome).toBe("failed");
  });

  it("bounds same-clock durations: out-of-range becomes null, not clamped", () => {
    const { clock, advance } = fakeClock();
    const timer = createLiveStageTimer({}, clock);
    beginLiveStage(timer, "transcription");
    advance(MAX_STAGE_DURATION_MS + 1);
    endLiveStage(timer, "transcription", "succeeded");
    const details = finalizeLiveStages(timer, { outcome: "applied", responseOutcome: "succeeded" });
    expect(details.stages.transcription.durationMs).toBeNull();
    expect(details.serverTotalMs).toBeNull();
  });

  it("derives capture-end-to-server and capture-end-to-decision from the client capture end", () => {
    const { clock, advance } = fakeClock(1_000_000);
    const timer = createLiveStageTimer({ captureStartedAtMs: 998_000, captureEndedAtMs: 999_400 }, clock);
    advance(250);
    const details = finalizeLiveStages(timer, { outcome: "applied", responseOutcome: "succeeded" });
    expect(details.clientCapture).toMatchObject({ captureStartedAtMs: 998_000, captureEndedAtMs: 999_400, captureDurationMs: 1_400 });
    expect(details.captureEndToServer).toEqual({ ms: 600, quality: "estimated", reason: null });
    expect(details.captureEndToDecision).toEqual({ ms: 850, quality: "estimated", reason: null });
  });

  it("flags a client clock ahead of the server as negative skew on both estimates", () => {
    const { clock } = fakeClock(1_000_000);
    const timer = createLiveStageTimer({ captureStartedAtMs: 1_004_000, captureEndedAtMs: 1_005_000 }, clock);
    const details = finalizeLiveStages(timer, { outcome: "applied", responseOutcome: "succeeded" });
    expect(details.captureEndToServer).toEqual({ ms: null, quality: "unavailable", reason: "negative-skew" });
    expect(details.captureEndToDecision).toEqual({ ms: null, quality: "unavailable", reason: "negative-skew" });
  });

  it("rejects non-integer or negative raw capture values", () => {
    const timer = createLiveStageTimer({ captureStartedAtMs: -5, captureEndedAtMs: "1000" });
    expect(timer.captureStartedAtMs).toBeNull();
    expect(timer.captureEndedAtMs).toBeNull();
  });

  it("is a no-op without a timer (ordinary requests)", () => {
    expect(() => beginLiveStage(undefined, "transcription")).not.toThrow();
    expect(() => endLiveStage(undefined, "transcription", "succeeded")).not.toThrow();
  });
});

describe("validation attempt scope", () => {
  it("attaches a stage timer only to ingestLiveAudio", () => {
    const ctx = ctxWith({});
    expect(createValidationAttemptScope(ctx, "recitation.ingestLiveAudio", { turnId: "t-1" }).liveStages).toBeDefined();
    expect(createValidationAttemptScope(ctx, "recitation.evaluate", {}).liveStages).toBeUndefined();
    expect(createValidationAttemptScope(ctx, "recitation.evaluateWithTutor", {}).liveStages).toBeUndefined();
    expect(createValidationAttemptScope(ctx, "recitation.startLive", {}).liveStages).toBeUndefined();
  });
});

describe("live observation acknowledgement context and stage events", () => {
  const response = (status: string, appliedSequence: number) => ({
    acknowledgement: { status, turnId: "turn-1", chunkId: "chunk-2", sequence: 2, appliedSequence },
    stream: { streamId: "s-1", tracker: { surah: 1, ayah: 2, expectedWordIndex: 3 } },
    recognitionStatus: status === "applied" ? "transcribed" : "not-run",
    event: null,
    recitation: null,
    tutor: null,
  });

  it.each([
    ["applied", 2],
    ["duplicate", 1],
    ["out-of-order", 1],
    ["stale", 1],
    ["rejected", 1],
  ] as const)("records acknowledgementStatus=%s and appliedSequence on the checkpoint and the stage event", (status, appliedSequence) => {
    const run = activateValidationRun(createRunId());
    const timer = createLiveStageTimer({ turnComplete: false, captureStartedAtMs: 0, captureEndedAtMs: 10 });
    observeLiveRouterResult(run, "recitation.ingestLiveAudio", response(status, appliedSequence), {
      attemptId: "turn-1", liveStages: timer,
    });
    const [checkpoint] = run.ledger.eventsOfType("position.checkpoint");
    expect(checkpoint.details).toMatchObject({ acknowledgementStatus: status, appliedSequence, sequence: 2 });
    const [stage] = run.ledger.eventsOfType("live.stage-timing");
    expect(stage.attemptId).toBe("turn-1");
    expect(stage.details).toMatchObject({
      schema: "quran.validation.live-stages.v1",
      route: "live-interim",
      outcome: status,
      acknowledgementStatus: status,
      appliedSequence,
    });
  });

  it("drops an unknown acknowledgement status instead of recording free text", () => {
    const run = activateValidationRun(createRunId());
    observeLiveRouterResult(run, "recitation.ingestLiveAudio", response("ٱلْحَمْدُ", 1), {
      liveStages: createLiveStageTimer({}),
    });
    const [checkpoint] = run.ledger.eventsOfType("position.checkpoint");
    expect(checkpoint.details).not.toHaveProperty("acknowledgementStatus");
    expect(run.ledger.eventsOfType("live.stage-timing")[0].details.outcome).toBe("unknown");
  });

  it("records no stage event when no timer was attached", () => {
    const run = activateValidationRun(createRunId());
    observeLiveRouterResult(run, "recitation.ingestLiveAudio", response("applied", 2));
    expect(run.ledger.eventsOfType("live.stage-timing")).toHaveLength(0);
  });

  it("records a failed request by stable code only", () => {
    const run = activateValidationRun(createRunId());
    const timer = createLiveStageTimer({ turnComplete: true });
    beginLiveStage(timer, "transcription");
    const error = Object.assign(new Error("upstream said ٱلْحَمْدُ with key sk-live-123"), { code: "BAD_GATEWAY" });
    observeLiveRouterFailure(run, "recitation.ingestLiveAudio", error, { attemptId: "turn-x", liveStages: timer });
    observeLiveRouterFailure(run, "recitation.startLive", error, { liveStages: timer });
    const events = run.ledger.eventsOfType("live.stage-timing");
    expect(events).toHaveLength(1);
    expect(events[0].details).toMatchObject({
      route: "live-final",
      outcome: "failed",
      errorCode: "BAD_GATEWAY",
      stages: { transcription: { outcome: "interrupted" }, response: { outcome: "failed" } },
    });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("upstream");
    expect(serialized).not.toContain("sk-live-123");
    expect(serialized).not.toMatch(/[؀-ۿ]/);
  });

  it("serializes only numbers, enums and token IDs (privacy)", () => {
    const run = activateValidationRun(createRunId());
    const timer = createLiveStageTimer({
      turnComplete: false,
      captureStartedAtMs: 1_000,
      captureEndedAtMs: 2_000,
      audioBase64: "QUJDRA==",
      transcript: "ٱلْحَمْدُ لِلَّهِ",
      expectedArabic: "ٱلْحَمْدُ",
      openId: "learner-1",
    });
    beginLiveStage(timer, "transcription");
    endLiveStage(timer, "transcription", "failed", "TRANSCRIPTION_FAILED");
    observeLiveRouterResult(run, "recitation.ingestLiveAudio", {
      ...response("applied", 2),
      transcript: "ٱلْحَمْدُ لِلَّهِ",
      recognitionStatus: "unavailable",
    }, { liveStages: timer });
    const [event] = run.ledger.eventsOfType("live.stage-timing");
    expect(event.details).toMatchObject({
      recognitionStatus: "unavailable",
      stages: { transcription: { outcome: "failed", errorCode: "TRANSCRIPTION_FAILED" } },
    });
    const serialized = JSON.stringify(event);
    for (const forbidden of ["QUJDRA==", "learner-1", "transcript\"", "expectedArabic", "audioBase64"]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(serialized).not.toMatch(/[؀-ۿ]/);
  });
});
