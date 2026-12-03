/**
 * Connects the existing client validation capture to the real live Tutor
 * flow. Wave 0 wiring: no new validation system, no behavior change.
 *
 * When a staff validation run is active (`?validation=1&validationRunId=…`),
 * this hook creates one {@link ClientValidationLog} and returns drop-in
 * instrumentation callbacks for the hooks that already expose an additive
 * `onInstrument` channel:
 *
 * - `useTutorPlaybackOrchestrator` → `instrumentPlayback`
 *   - `tts.step` with `spoken: true` → a `tutor` playback interval
 *     (`playback.started` / `playback.ended`, backdated from `audibleMs`)
 *   - `qari.step` with `audible: true` → a `qari` playback interval
 *   - non-audible steps → a numeric `client.event` trace, never an interval
 *   - `mic.reopened` → `mic.reopened` with the resume scope and the measured
 *     gap since playback ended
 * - `useLiveRecitationStream` → `instrumentLive`
 *   - `stream.opened` (opened / no-stream / failed), `stream.lost` and
 *     `interim.abandoned` (retry exhausted) → allow-listed `client.event`s
 *   - each send, retry (`retry: true`), answer (`acknowledgementStatus`,
 *     `appliedSequence`) and failure rides the existing interim
 *     `attempt.lifecycle` traces
 * - `useContinuousTutorAudio` → `instrumentCapture`
 *   - `vad.turnOpened` (speech confirmed), `vad.turnEnded` (the detector
 *     ended the turn), `capture.turnSettled` (the recorder settled), keyed
 *     by the capture turn ID
 * - a server word-omitted interruption → `recordInterruption`
 *   - one local `tutor.interrupted` event with response-received and
 *     capture-closed timing, recorded after capture was already interrupted
 * - capture, live stream, and finalised-turn review → `traceAttempt`
 *   - one `attempt.lifecycle` event per step (capture started/finalised,
 *     submission eligible/started/responded/failed/skipped), details
 *     allow-listed by `sanitizeAttemptTraceDetails`; aggregate view via
 *     `window.__quranValidationLog.attemptLifecycleSummary()`
 *
 * Outside a validation run every callback is `undefined` and no log exists,
 * so ordinary sessions are byte-for-byte unaffected: the hooks treat an
 * unset `onInstrument` as "do not instrument".
 *
 * What is recorded is timing and enums only: playback source
 * (`tutor`/`qari`), resume scope (`word`/`ayah`), durations in milliseconds.
 * Locale message keys, Quran text, transcripts, audio, and PII are never
 * forwarded — the mapping picks known-numeric fields explicitly rather than
 * spreading the hook's details object.
 *
 * The log is observation-only. It never calls the network, so recording
 * playback evidence cannot mutate Quran state: the server remains the sole
 * authority for position, correction, and advancement. Within one run the log
 * is also persisted to sessionStorage (scoped by runId) so a page reload
 * resumes the same evidence instead of orphaning it; the persisted copy is
 * cleared only when the run is finalized or a new run is explicitly created.
 *
 * Staff export (validation mode only): the log is exposed as
 * `window.__quranValidationLog`; the rehearsal runbook copies
 * `JSON.stringify(window.__quranValidationLog.toJSON())` from the devtools
 * console and joins it with the server ledger on `runId` (+ `correlationId`
 * where the server echoed one).
 */
import { useRef } from "react";
import type { LiveWordOmittedEvent } from "@shared/liveRecitation";
import type { CaptureInstrumentKind } from "./useContinuousTutorAudio";
import type { LiveAnswerMeta, LiveStreamInstrumentKind } from "./useLiveRecitationStream";
import {
  collectDeviceMetadata,
  createClientValidationLog,
  getActiveValidationRunId,
  loadValidationEvidence,
  type AttemptTraceFn,
  type ClientValidationLog,
} from "@/lib/validationCapture";

/** The orchestrator kinds this wiring accepts. Mirrors its `onInstrument`. */
export type PlaybackInstrumentKind = "tts.step" | "qari.step" | "mic.reopened";
/** The live-stream kinds this wiring accepts. Mirrors its `onInstrument`. */
export type LiveInstrumentKind = LiveStreamInstrumentKind;

/** What Home knows about one server interruption, after capture closed. */
export type InterruptionRecordInput = {
  omission: LiveWordOmittedEvent;
  meta: LiveAnswerMeta | undefined;
  /** Client clock, read right after `continuous.interrupt()` returned. */
  captureClosedAtMs: number;
  captureWasOpen: boolean;
};

export type ClientValidationWiring = {
  /** The run log, or null outside a staff validation run. */
  log: ClientValidationLog | null;
  /**
   * Drop-in for `useTutorPlaybackOrchestrator`'s `onInstrument`. `undefined`
   * when no validation run is active.
   */
  instrumentPlayback:
    | ((kind: PlaybackInstrumentKind, details: Record<string, unknown>) => void)
    | undefined;
  /**
   * Drop-in for `useLiveRecitationStream`'s `onInstrument`. `undefined` when
   * no validation run is active.
   */
  instrumentLive:
    | ((kind: LiveInstrumentKind, details: Record<string, unknown>) => void)
    | undefined;
  /**
   * Per-attempt submission lifecycle tracing for the capture hook, the live
   * stream, and the finalised-turn review. `undefined` when no validation run
   * is active.
   */
  traceAttempt: AttemptTraceFn | undefined;
  /** Drop-in for `useContinuousTutorAudio`'s `onInstrument`. */
  instrumentCapture:
    | ((kind: CaptureInstrumentKind, details: Record<string, unknown>, ids: { attemptId: string }) => void)
    | undefined;
  /**
   * Records one local `tutor.interrupted` event. Call only AFTER
   * `continuous.interrupt()` has run; it never touches the network.
   */
  recordInterruption: ((input: InterruptionRecordInput) => void) | undefined;
};

const NO_WIRING: ClientValidationWiring = {
  log: null,
  instrumentPlayback: undefined,
  instrumentLive: undefined,
  traceAttempt: undefined,
  instrumentCapture: undefined,
  recordInterruption: undefined,
};

/** Finite numbers pass; everything else is not evidence. */
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * One playback interval, backdated from the step's measured audible
 * duration. The orchestrator reports the step at resolution time; the
 * interval is [resolution − audibleMs, resolution].
 */
function recordInterval(log: ClientValidationLog, source: "tutor" | "qari", audibleMs: number): void {
  const endedAt = Date.now();
  const startedAt = endedAt - Math.max(0, audibleMs);
  log.recordPlaybackStarted(source, { t: new Date(startedAt).toISOString() });
  log.recordPlaybackEnded(source, { t: new Date(endedAt).toISOString() });
}

/** Validation-mode-only staff handle for exporting the log. Never in production. */
function exposeForStaffExport(log: ClientValidationLog): void {
  try {
    if (typeof window !== "undefined") {
      (window as unknown as { __quranValidationLog?: ClientValidationLog }).__quranValidationLog = log;
    }
  } catch {
    /* a locked-down embedder: export is then unavailable, recording continues */
  }
}

/**
 * Gives every attempt that was in flight during a page reload an explicit
 * terminal stage. Only attempts whose request actually left the browser
 * (`submission.started` with no later terminal stage) are marked — a capture
 * that never finalised was abandoned, not interrupted, and stays
 * `incomplete`. The mark is honest about what happened: `page-reloaded`,
 * never a fabricated server outcome.
 */
function markReloadInterruptedAttempts(log: ClientValidationLog): void {
  for (const attempt of log.attemptLifecycleSummary().attempts) {
    if (attempt.outcome !== "incomplete") continue;
    if (!attempt.stages.includes("submission.started")) continue;
    log.recordAttemptLifecycle({
      stage: "submission.failed",
      path: attempt.path,
      attemptId: attempt.attemptId,
      details: { errorCode: "page-reloaded", willRetry: false },
    });
  }
}

function createWiring(): ClientValidationWiring {
  const runId = getActiveValidationRunId();
  if (!runId) return NO_WIRING;
  // Restore before recording anything new: the log used to be in-memory
  // only, so a page reload started a blank log and orphaned the server's
  // correlation ids on the client side (run_e6872ef0aa84e7b7dc7ac447).
  // Restoring is scoped to this runId — another run's evidence never loads.
  const restored = loadValidationEvidence(runId);
  const log = createClientValidationLog({
    runId,
    initialEvents: restored ?? undefined,
    persist: true,
  });
  if (restored && restored.length > 0) {
    // Attempts that reached the network but never got a terminal stage were
    // in flight when the page went away. The server may hold a response the
    // client never saw, so each gets an explicit terminal stage instead of
    // silently staying "incomplete".
    markReloadInterruptedAttempts(log);
  } else {
    log.recordDeviceMetadata(collectDeviceMetadata());
  }
  log.record("session.start", { resumed: restored !== null && restored.length > 0 });
  exposeForStaffExport(log);

  const instrumentPlayback = (kind: PlaybackInstrumentKind, details: Record<string, unknown>): void => {
    if (kind === "tts.step") {
      // Only an actually-spoken sentence is app audio. A shown-only sentence
      // holds the mic closed but makes no sound: no ECHO-01 interval.
      // The locale message key is deliberately not forwarded.
      if (details["spoken"] === true) {
        recordInterval(log, "tutor", num(details["audibleMs"]) ?? 0);
      } else {
        log.recordInstrumentation("tts.step", { audibleMs: 0 });
      }
      return;
    }
    if (kind === "qari.step") {
      if (details["audible"] === true) {
        recordInterval(log, "qari", num(details["audibleMs"]) ?? 0);
      } else {
        log.recordInstrumentation("qari.step", { audibleMs: 0 });
      }
      return;
    }
    // mic.reopened — the microphone actually opened, and how long after
    // playback ended. Only the resume scope and the numeric gap are kept.
    const scope = details["scope"];
    const extra: Record<string, unknown> = {};
    const gapMs = num(details["msSincePlaybackEnd"]);
    if (gapMs !== null) extra["msSincePlaybackEnd"] = gapMs;
    log.recordMicReopened(scope === "word" || scope === "ayah" ? scope : undefined, undefined, extra);
  };

  // Both channels below go through the log's per-kind runtime allow-list
  // (INSTRUMENTATION_SCHEMA): only typed numbers, enums and token join IDs
  // survive, whatever the hook passes.
  const instrumentLive = (kind: LiveInstrumentKind, details: Record<string, unknown>): void => {
    if (kind === "interim.abandoned" || kind === "stream.opened" || kind === "stream.lost") {
      log.recordInstrumentation(kind, details);
    }
  };

  const instrumentCapture = (
    kind: CaptureInstrumentKind,
    details: Record<string, unknown>,
    ids: { attemptId: string },
  ): void => {
    if (kind === "vad.turnOpened" || kind === "vad.turnEnded" || kind === "capture.turnSettled") {
      log.recordInstrumentation(kind, details, { attemptId: ids.attemptId });
    }
  };

  const recordInterruption = (input: InterruptionRecordInput): void => {
    const meta = input.meta;
    const diff = (later: number | undefined, earlier: number | undefined) =>
      typeof later === "number" && typeof earlier === "number" ? later - earlier : undefined;
    log.recordTutorInterrupted(
      {
        source: "server-word-omitted",
        surah: input.omission.surah,
        ayah: input.omission.ayah,
        targetWordIndex: input.omission.targetWordIndex,
        heardThroughWordIndex: input.omission.heardThroughWordIndex,
        evidence: input.omission.evidence,
        streamId: meta?.streamId,
        chunkId: meta?.chunkId,
        sequence: meta?.sequence,
        appliedSequence: meta?.appliedSequence,
        acknowledgementStatus: meta?.acknowledgementStatus,
        sendAttempt: meta?.sendAttempt,
        captureEndedAtMs: meta?.captureEndedAtMs,
        requestSentAtMs: meta?.requestSentAtMs,
        responseReceivedAtMs: meta?.responseReceivedAtMs,
        captureClosedAtMs: input.captureClosedAtMs,
        requestRoundTripMs: diff(meta?.responseReceivedAtMs, meta?.requestSentAtMs),
        responseToCaptureClosedMs: diff(input.captureClosedAtMs, meta?.responseReceivedAtMs),
        captureEndToResponseMs: diff(meta?.responseReceivedAtMs, meta?.captureEndedAtMs),
        captureEndToCaptureClosedMs: diff(input.captureClosedAtMs, meta?.captureEndedAtMs),
        captureWasOpen: input.captureWasOpen,
      },
      { attemptId: meta?.turnId ?? null },
    );
  };

  const traceAttempt: AttemptTraceFn = (input) => {
    log.recordAttemptLifecycle(input);
  };

  return { log, instrumentPlayback, instrumentLive, traceAttempt, instrumentCapture, recordInterruption };
}

/**
 * The validation wiring for the live Tutor flow. Created once per mount;
 * stable across renders. Outside a staff validation run this returns nulls
 * and undefineds — the instrumented hooks then behave exactly as uninstrumented.
 */
export function useClientValidationWiring(): ClientValidationWiring {
  const stateRef = useRef<ClientValidationWiring | null>(null);
  if (stateRef.current === null) {
    stateRef.current = createWiring();
  }
  return stateRef.current;
}
