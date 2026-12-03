/**
 * @vitest-environment happy-dom
 *
 * Live word-position pilot, Slice 2: the live stream reports stream open,
 * send, retry, retry exhaustion, lost-stream and the server's acknowledgement
 * status to staff validation instrumentation, and hands an interruption its
 * request's join IDs and client-clock timing. Ordinary sessions pass no
 * callbacks and stream exactly as before.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_RETRY,
  useLiveRecitationStream,
  type LiveAnswerMeta,
  type LiveRecitationStream,
  type UseLiveRecitationStreamInput,
} from "./useLiveRecitationStream";
import type { LiveTutorServerEvent } from "@/lib/tutorLiveTransport";
import type { InterimTurnAudio } from "./useContinuousTutorAudio";
import type { AttemptTraceInput } from "@/lib/validationCapture";

/* ------------------------------------------------------------------ fakes */

const networkDown = () => Promise.reject(new Error("network down"));
/** What `ingestLiveAudio` does in the current test. Network down by default. */
let ingestImpl: (payload: unknown) => Promise<unknown> = networkDown;

/**
 * Deterministic FileReader.
 *
 * The hook encodes interim audio through `blobToBase64`, which uses the real
 * `FileReader` — and happy-dom's FileReader completes through real timers
 * that `vi.useFakeTimers()` does not govern (advancing the fake clock never
 * finishes a read). The test would then depend on wall-clock scheduling for
 * the first attempt to be dispatched, which is exactly the flake this file
 * had: under load the retry loop desynchronised from the real attempt count.
 * This stub resolves through the microtask queue only, so the whole
 * send → retry → abandon chain is deterministic under fake timers.
 */
class DeterministicFileReader {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  result: string | null = null;
  readAsDataURL(_blob: Blob): void {
    void Promise.resolve().then(() => {
      this.result = "data:audio/webm;base64,ZHVtbXktYXVkaW8=";
      this.onload?.();
    });
  }
}

let startLiveImpl: () => Promise<unknown> = () => Promise.resolve(startLiveAnswer);
// Stable like a memoised mutation, so a closed stream is not re-opened by a re-render.
const stableStartLive = { mutateAsync: () => startLiveImpl() };
const startLiveAnswer = {
  stream: { streamId: "stream-1", lastSequence: 0 },
  nextChannel: "keep-listening" as const,
  tutor: null,
};

vi.mock("@/lib/trpc", () => ({
  trpc: {
    recitation: {
      startLive: { useMutation: () => stableStartLive },
      ingestLiveAudio: { useMutation: () => ({ mutateAsync: (payload: unknown) => ingestImpl(payload) }) },
    },
  },
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let latest: LiveRecitationStream | null = null;
const instrumented: Array<{ kind: string; details: Record<string, unknown> }> = [];
const traces: AttemptTraceInput[] = [];
const events: Array<{ event: LiveTutorServerEvent; meta?: LiveAnswerMeta }> = [];

function baseInput(overrides: Partial<UseLiveRecitationStreamInput> = {}): UseLiveRecitationStreamInput {
  return {
    enabled: true,
    reference: { sessionId: "session-1", revision: 1 },
    learningLevel: "qaida",
    uiLanguage: "en",
    onEvent: (event, meta) => {
      events.push({ event, meta });
    },
    onInstrument: (kind, details) => {
      instrumented.push({ kind, details });
    },
    onAttemptTrace: (input) => {
      traces.push(input);
    },
    ...overrides,
  };
}

function renderStream(input: UseLiveRecitationStreamInput) {
  function Probe() {
    latest = useLiveRecitationStream(input);
    return null;
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  return act(async () => {
    root?.render(<Probe />);
  });
}

function chunk(): InterimTurnAudio {
  return {
    blob: new Blob(["audio"], { type: "audio/webm" }),
    mimeType: "audio/webm",
    scope: "ayah",
    turnId: "turn-1",
    captureStartedAtMs: 1000,
    captureEndedAtMs: 4000,
  };
}

/** Flush the promise chain and one retry delay, in order. */
async function flushAttempt() {
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    vi.advanceTimersByTime(LIVE_RETRY.delayMs + 10);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

/**
 * Wait until the first attempt is actually in flight.
 *
 * `sendInterim` dispatches the first attempt asynchronously (through the
 * stubbed FileReader above), so the bounded retry loop must not start driving
 * fake-timer retries before that dispatch has happened — otherwise the loop
 * desynchronises from the hook's real attempt count. Polling
 * `awaitingAnswer` — set synchronously when an attempt is dispatched and
 * held through its retries — keeps the loop aligned with reality. Bounded:
 * if the attempt never starts the test fails on its assertions instead of
 * hanging.
 */
async function waitForFirstAttempt() {
  for (let i = 0; i < 50 && !latest?.awaitingAnswer; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("FileReader", DeterministicFileReader);
  latest = null;
  instrumented.length = 0;
  traces.length = 0;
  ingestImpl = networkDown;
  startLiveImpl = () => Promise.resolve(startLiveAnswer);
  events.length = 0;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  if (container) {
    container.remove();
    container = null;
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ tests */

function ack(status: string, sequence: number, appliedSequence: number) {
  return { status, turnId: "turn-1", chunkId: `turn-1:${sequence}`, sequence, appliedSequence };
}

function answer(overrides: Record<string, unknown> = {}) {
  return {
    acknowledgement: ack("applied", 1, 1),
    stream: { streamId: "stream-1", lastSequence: 1 },
    recognitionStatus: "transcribed",
    event: null,
    nextChannel: "keep-listening",
    timing: {},
    recitation: null,
    tutor: null,
    ...overrides,
  };
}

const OMISSION = {
  type: "word-omitted", surah: 1, ayah: 2, targetWordIndex: 3,
  targetArabic: "رَبِّ", evidence: "repeated-stable-later-word", heardThroughWordIndex: 4,
};

async function openAndSend() {
  await renderStream(baseInput());
  await act(async () => { await Promise.resolve(); });
  await act(async () => { latest?.sendInterim(chunk()); });
  await waitForFirstAttempt();
  await act(async () => { await Promise.resolve(); });
}

describe("stream open instrumentation", () => {
  it("records the opened stream with its join ID, last sequence and directive", async () => {
    await renderStream(baseInput());
    await act(async () => { await Promise.resolve(); });
    expect(instrumented).toEqual([{
      kind: "stream.opened",
      details: expect.objectContaining({ outcome: "opened", streamId: "stream-1", lastSequence: 0, directive: "keep-listening" }),
    }]);
    expect(instrumented[0].details.elapsedMs).toEqual(expect.any(Number));
  });

  it("records a refused open as no-stream and an unreachable one as failed", async () => {
    startLiveImpl = () => Promise.resolve({ stream: null, nextChannel: "do-not-listen", tutor: { status: "stale" } });
    await renderStream(baseInput());
    await act(async () => { await Promise.resolve(); });
    expect(instrumented[0]).toMatchObject({ kind: "stream.opened", details: { outcome: "no-stream", tutorStatus: "stale" } });
    expect(latest?.open).toBe(false);

    await act(async () => { root?.unmount(); });
    instrumented.length = 0;
    startLiveImpl = () => Promise.reject(new Error("offline"));
    await renderStream(baseInput());
    await act(async () => { await Promise.resolve(); });
    expect(instrumented[0]).toMatchObject({ kind: "stream.opened", details: { outcome: "failed" } });
    expect(JSON.stringify(instrumented)).not.toContain("offline");
  });
});

describe("send, retry and acknowledgement traces", () => {
  it("marks the re-send of a retained request as a retry of the same chunk and sequence, then records the ack", async () => {
    let calls = 0;
    const payloads: Array<Record<string, unknown>> = [];
    ingestImpl = (payload) => {
      payloads.push(payload as Record<string, unknown>);
      calls += 1;
      return calls === 1 ? Promise.reject(new Error("network down")) : Promise.resolve(answer());
    };
    await openAndSend();
    await flushAttempt();
    await act(async () => { await Promise.resolve(); });

    const started = traces.filter((trace) => trace.stage === "submission.started");
    expect(started.map((trace) => [trace.details?.attempt, trace.details?.retry])).toEqual([[1, false], [2, true]]);
    expect(new Set(started.map((trace) => trace.attemptId))).toEqual(new Set(["turn-1:1"]));
    expect(started.every((trace) => trace.details?.sequence === 1 && trace.details?.streamId === "stream-1")).toBe(true);
    // Retried byte for byte.
    expect(payloads[1]).toEqual(payloads[0]);

    const [responded] = traces.filter((trace) => trace.stage === "submission.responded");
    expect(responded.details).toMatchObject({
      attempt: 2, acknowledgementStatus: "applied", appliedSequence: 1, streamId: "stream-1", recognitionStatus: "transcribed",
    });
  });

  it("records retry exhaustion with the attempt count, sequence and stream", async () => {
    await openAndSend();
    for (let attempt = 0; attempt < LIVE_RETRY.maxAttempts; attempt += 1) await flushAttempt();
    await act(async () => { await Promise.resolve(); });
    const abandoned = instrumented.find((entry) => entry.kind === "interim.abandoned");
    expect(abandoned?.details).toEqual({ attempts: LIVE_RETRY.maxAttempts, sequence: 1, streamId: "stream-1" });
    const lastFailed = traces.filter((trace) => trace.stage === "submission.failed").at(-1);
    expect(lastFailed?.details).toMatchObject({ willRetry: false, streamId: "stream-1" });
  });

  it("records a lost stream and closes it", async () => {
    ingestImpl = () => Promise.resolve(answer({ acknowledgement: ack("lost-stream", 1, 0), stream: null }));
    await openAndSend();
    expect(instrumented.find((entry) => entry.kind === "stream.lost")?.details).toEqual({
      streamId: "stream-1", sequence: 1, appliedSequence: 0, attempt: 1,
    });
    await act(async () => { await Promise.resolve(); });
    expect(latest?.open).toBe(false);
    expect(events.at(-1)?.meta).toMatchObject({ acknowledgementStatus: "lost-stream", appliedSequence: 0 });
  });

  it.each(["duplicate", "out-of-order", "stale", "rejected"] as const)(
    "carries the %s acknowledgement status and appliedSequence on the trace and the answer metadata",
    async (status) => {
      ingestImpl = () => Promise.resolve(answer({ acknowledgement: ack(status, 1, 0) }));
      await openAndSend();
      const [responded] = traces.filter((trace) => trace.stage === "submission.responded");
      expect(responded.details).toMatchObject({ acknowledgementStatus: status, appliedSequence: 0 });
      expect(events.at(-1)).toMatchObject({
        event: { type: "not-applied" },
        meta: { acknowledgementStatus: status, appliedSequence: 0, chunkId: "turn-1:1", sequence: 1 },
      });
    },
  );
});

describe("interruption answer metadata", () => {
  it("hands the interrupt event its request's join IDs and client-clock timing", async () => {
    ingestImpl = () => Promise.resolve(answer({
      event: OMISSION,
      nextChannel: "interrupt-learner",
      tutor: { status: "updated", session: { sessionId: "session-1", revision: 2 }, action: { kind: "play-target-word" } },
    }));
    await openAndSend();
    const interrupt = events.find((entry) => entry.event.type === "interrupt");
    expect(interrupt?.meta).toMatchObject({
      streamId: "stream-1",
      turnId: "turn-1",
      chunkId: "turn-1:1",
      sequence: 1,
      sendAttempt: 1,
      captureEndedAtMs: 4000,
      acknowledgementStatus: "applied",
      appliedSequence: 1,
    });
    const meta = interrupt!.meta!;
    expect(meta.responseReceivedAtMs).toBeGreaterThanOrEqual(meta.requestSentAtMs);
    // The metadata is identifiers and numbers only.
    expect(JSON.stringify(meta)).not.toMatch(/[\u0600-\u06FF]/);
    expect(JSON.stringify(meta)).not.toContain("ZHVtbXktYXVkaW8=");
  });
});

describe("ordinary sessions", () => {
  it("streams the same requests with no instrumentation callbacks and never throws", async () => {
    const payloads: unknown[] = [];
    ingestImpl = (payload) => { payloads.push(payload); return Promise.resolve(answer()); };
    await renderStream(baseInput({ onInstrument: undefined, onAttemptTrace: undefined }));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { latest?.sendInterim(chunk()); });
    await waitForFirstAttempt();
    await act(async () => { await Promise.resolve(); });
    expect(payloads).toHaveLength(1);
    expect(instrumented).toEqual([]);
    expect(traces).toEqual([]);
    expect(events.at(-1)?.event.type).toBe("tracking");
  });
});
