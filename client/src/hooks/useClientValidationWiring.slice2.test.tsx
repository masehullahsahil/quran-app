/**
 * @vitest-environment happy-dom
 *
 * Slice 2 of the live word-position pilot instrumentation, at the wiring
 * layer: a server word-omitted interruption becomes one local
 * `tutor.interrupted` event with its response / capture-closed timing; VAD,
 * capture and stream lifecycle details pass through the per-kind runtime
 * allow-list; and an ordinary (non-validation) session gets no wiring at all
 * — no log, no persistence, no network.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useClientValidationWiring, type ClientValidationWiring } from "./useClientValidationWiring";
import type { LiveAnswerMeta } from "./useLiveRecitationStream";
import type { LiveWordOmittedEvent } from "@shared/liveRecitation";
import { clearAllValidationEvidence, type ClientValidationEvent } from "@/lib/validationCapture";

const RUN_ID = "run_aaaaaaaaaaaaaaaaaaaaaaaa";
const ARABIC = "بِسْمِ";

function setUrl(search: string) {
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
    `http://localhost/${search}`,
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mountWiring(): Promise<ClientValidationWiring> {
  const holder: { wiring: ClientValidationWiring | null } = { wiring: null };
  function Probe() {
    holder.wiring = useClientValidationWiring();
    return null;
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root?.render(<Probe />); });
  if (!holder.wiring) throw new Error("wiring hook did not mount");
  return holder.wiring;
}

function omission(overrides: Partial<LiveWordOmittedEvent> = {}): LiveWordOmittedEvent {
  return {
    type: "word-omitted",
    surah: 1,
    ayah: 2,
    targetWordIndex: 3,
    targetArabic: ARABIC,
    evidence: "finalized-later-word",
    heardThroughWordIndex: 5,
    ...overrides,
  };
}

function meta(overrides: Partial<LiveAnswerMeta> = {}): LiveAnswerMeta {
  return {
    streamId: "stream-1",
    turnId: "turn-7",
    chunkId: "chunk-7-2",
    sequence: 4,
    sendAttempt: 2,
    captureEndedAtMs: 10_000,
    requestSentAtMs: 10_050,
    responseReceivedAtMs: 10_400,
    acknowledgementStatus: "applied",
    appliedSequence: 4,
    ...overrides,
  } as LiveAnswerMeta;
}

function eventsOf(wiring: ClientValidationWiring, type: string): ClientValidationEvent[] {
  return (wiring.log?.events ?? []).filter((event) => event.type === type);
}

beforeEach(() => {
  clearAllValidationEvidence();
  sessionStorage.clear();
  localStorage.clear();
  delete (window as unknown as { __quranValidationLog?: unknown }).__quranValidationLog;
  setUrl("");
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  container?.remove();
  container = null;
  vi.restoreAllMocks();
  setUrl("");
});

describe("tutor.interrupted (server word-omitted)", () => {
  it("records the response-received and capture-closed timing, joined on the turn", async () => {
    setUrl(`?validation=1&validationRunId=${RUN_ID}`);
    const wiring = await mountWiring();
    wiring.recordInterruption?.({
      omission: omission(),
      meta: meta(),
      captureClosedAtMs: 10_410,
      captureWasOpen: true,
    });
    const [event] = eventsOf(wiring, "tutor.interrupted");
    expect(event).toBeDefined();
    expect(event.runId).toBe(RUN_ID);
    expect(event.attemptId).toBe("turn-7");
    expect(event.details).toEqual({
      source: "server-word-omitted",
      surah: 1,
      ayah: 2,
      targetWordIndex: 3,
      heardThroughWordIndex: 5,
      evidence: "finalized-later-word",
      streamId: "stream-1",
      chunkId: "chunk-7-2",
      sequence: 4,
      appliedSequence: 4,
      acknowledgementStatus: "applied",
      sendAttempt: 2,
      captureEndedAtMs: 10_000,
      requestSentAtMs: 10_050,
      responseReceivedAtMs: 10_400,
      captureClosedAtMs: 10_410,
      requestRoundTripMs: 350,
      responseToCaptureClosedMs: 10,
      captureEndToResponseMs: 400,
      captureEndToCaptureClosedMs: 410,
      captureWasOpen: true,
    });
  });

  it("never serialises the omitted word, and drops unsafe join IDs", async () => {
    setUrl(`?validation=1&validationRunId=${RUN_ID}`);
    const wiring = await mountWiring();
    wiring.recordInterruption?.({
      omission: omission(),
      meta: meta({ turnId: "turn with spaces", chunkId: ARABIC }),
      captureClosedAtMs: 10_410,
      captureWasOpen: false,
    });
    const [event] = eventsOf(wiring, "tutor.interrupted");
    expect(event.attemptId).toBeNull();
    expect(event.details).not.toHaveProperty("chunkId");
    expect(event.details).not.toHaveProperty("targetArabic");
    expect(event.details.captureWasOpen).toBe(false);
    const serialised = JSON.stringify(wiring.log?.events) + JSON.stringify({ ...sessionStorage });
    expect(serialised).not.toContain(ARABIC);
    expect(serialised).not.toMatch(/audio|transcript|hash/i);
  });

  it("records what is known when the answer meta is missing, without inventing timing", async () => {
    setUrl(`?validation=1&validationRunId=${RUN_ID}`);
    const wiring = await mountWiring();
    wiring.recordInterruption?.({ omission: omission(), meta: undefined, captureClosedAtMs: 5, captureWasOpen: true });
    const [event] = eventsOf(wiring, "tutor.interrupted");
    expect(event.attemptId).toBeNull();
    expect(event.details).toMatchObject({ captureClosedAtMs: 5, captureWasOpen: true, targetWordIndex: 3 });
    for (const key of ["requestRoundTripMs", "responseToCaptureClosedMs", "captureEndToResponseMs", "streamId"]) {
      expect(event.details).not.toHaveProperty(key);
    }
  });

  it("is local only: recording an interruption makes no network call", async () => {
    setUrl(`?validation=1&validationRunId=${RUN_ID}`);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const beaconSpy = vi.fn();
    Object.defineProperty(navigator, "sendBeacon", { value: beaconSpy, configurable: true });
    const wiring = await mountWiring();
    wiring.recordInterruption?.({ omission: omission(), meta: meta(), captureClosedAtMs: 10_410, captureWasOpen: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(beaconSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("capture and stream lifecycle through the allow-list", () => {
  it("records VAD/capture kinds with the turn join and only schema fields", async () => {
    setUrl(`?validation=1&validationRunId=${RUN_ID}`);
    const wiring = await mountWiring();
    wiring.instrumentCapture?.("vad.turnOpened", { scope: "ayah", msSinceArmed: 120, noiseFloor: 0.01, transcript: "x" }, { attemptId: "turn-1" });
    wiring.instrumentCapture?.("vad.turnEnded", { scope: "ayah", vadEndReason: "silence", voicedMs: 900, audioBase64: "AAAA" }, { attemptId: "turn-1" });
    wiring.instrumentCapture?.("capture.turnSettled", { scope: "ayah", settledBy: "recorder-stop", submitted: true, bytes: 2048, audioHash: "abc" }, { attemptId: "turn-1" });
    const recorded = (wiring.log?.events ?? []).filter((event) => event.type === "client.event");
    expect(recorded.map((event) => [event.details.kind, event.attemptId])).toEqual([
      ["vad.turnOpened", "turn-1"],
      ["vad.turnEnded", "turn-1"],
      ["capture.turnSettled", "turn-1"],
    ]);
    const serialised = JSON.stringify(recorded);
    expect(serialised).not.toMatch(/transcript|audioBase64|audioHash|AAAA/);
  });

  it("records stream opened / lost through the same channel", async () => {
    setUrl(`?validation=1&validationRunId=${RUN_ID}`);
    const wiring = await mountWiring();
    wiring.instrumentLive?.("stream.opened", { outcome: "opened", streamId: "stream-1", lastSequence: 0, elapsedMs: 40 });
    wiring.instrumentLive?.("stream.lost", { streamId: "stream-1", sequence: 3, appliedSequence: 2, attempt: 1 });
    const kinds = (wiring.log?.events ?? [])
      .filter((event) => event.type === "client.event")
      .map((event) => event.details.kind);
    expect(kinds).toEqual(["stream.opened", "stream.lost"]);
  });
});

describe("ordinary sessions", () => {
  it("get no log, no callbacks, no persistence and no network", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const wiring = await mountWiring();
    expect(wiring).toEqual({
      log: null,
      instrumentPlayback: undefined,
      instrumentLive: undefined,
      traceAttempt: undefined,
      instrumentCapture: undefined,
      recordInterruption: undefined,
    });
    expect(sessionStorage.length).toBe(0);
    expect((window as unknown as { __quranValidationLog?: unknown }).__quranValidationLog).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("a validation flag without a well-formed run id is still ordinary", async () => {
    setUrl("?validation=1&validationRunId=not-a-run");
    const wiring = await mountWiring();
    expect(wiring.log).toBeNull();
    expect(wiring.recordInterruption).toBeUndefined();
    expect(wiring.instrumentCapture).toBeUndefined();
  });
});
