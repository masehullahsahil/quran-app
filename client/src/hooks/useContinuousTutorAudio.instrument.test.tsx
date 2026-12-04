/**
 * @vitest-environment happy-dom
 *
 * Live word-position pilot, Slice 2: the capture hook reports its real
 * lifecycle points to staff validation instrumentation — the detector
 * confirming speech, the detector ending a turn, and the recorder settling a
 * closed turn — with numbers and enums only, keyed by the turn ID. With no
 * callback (every ordinary session) capture is unchanged.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useContinuousTutorAudio,
  type CaptureInstrumentFn,
  type ContinuousTutorAudio,
  type FinalisedTurn,
} from "./useContinuousTutorAudio";
import { INSTRUMENTATION_SCHEMA } from "@/lib/validationCapture";

/* -------------------------------------------------------------- the fakes */

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported(type: string) { return type === "audio/webm"; }
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeRecorder.instances.push(this); }
  start() { this.state = "recording"; }
  /** A 250ms timeslice of silence, as a real recorder emits while running. */
  slice() {
    // Non-empty: a real MediaRecorder's silent timeslices carry container
    // bytes, so the blob is never empty even when nobody spoke.
    this.ondataavailable?.({ data: new Blob(["SILENT-SLICE"], { type: "audio/webm" }) });
  }
  stop() { this.state = "inactive"; }
  /** Final data, then onstop — the real browser order. */
  finish() {
    this.ondataavailable?.({ data: new Blob(["SILENT-TAIL"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}

/** Controllable microphone: silence (128) or simulated speech. */
const micInput = { speech: false };

class FakeAnalyser {
  fftSize = 1024;
  smoothingTimeConstant = 0.6;
  getByteTimeDomainData(buffer: Uint8Array) {
    if (micInput.speech) {
      // Alternating ±28 around the 128 zero line: RMS ≈ 0.22, well above the
      // 0.08 speech threshold, well below clipping.
      for (let i = 0; i < buffer.length; i += 1) buffer[i] = i % 2 === 0 ? 100 : 156;
    } else {
      buffer.fill(128);
    }
  }
  disconnect() {}
}

class FakeAudioContext {
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createAnalyser() { return new FakeAnalyser(); }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}

/* ------------------------------------------------------------ the harness */

type Instrumented = { kind: string; details: Record<string, unknown>; attemptId: string };
let controller: ContinuousTutorAudio;
const submitted: FinalisedTurn[] = [];
const instrumented: Instrumented[] = [];
let container: HTMLDivElement;
let root: Root;
let withInstrument = true;

const onInstrument: CaptureInstrumentFn = (kind, details, ids) => {
  instrumented.push({ kind, details, attemptId: ids.attemptId });
};

function Harness() {
  controller = useContinuousTutorAudio({
    onTurn: (turn) => submitted.push(turn),
    onInstrument: withInstrument ? onInstrument : undefined,
  });
  return null;
}

const latest = () => FakeRecorder.instances[FakeRecorder.instances.length - 1];
const kinds = () => instrumented.map((entry) => entry.kind);

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<Harness />); });
  await act(async () => { await controller.start(); });
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
}

beforeEach(() => {
  submitted.length = 0;
  instrumented.length = 0;
  FakeRecorder.instances.length = 0;
  micInput.speech = false;
  withInstrument = true;
  Object.defineProperty(window, "MediaRecorder", { value: FakeRecorder, configurable: true, writable: true });
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  (window as unknown as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    configurable: true, writable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
});

/** Speak for 1s, then go quiet long enough for the VAD to end the turn. */
async function reciteThenPause() {
  micInput.speech = true;
  await act(async () => { vi.advanceTimersByTime(1_000); });
  micInput.speech = false;
  latest().slice();
  await act(async () => { vi.advanceTimersByTime(2_500); });
}

describe("VAD and capture lifecycle instrumentation (live pilot Slice 2)", () => {
  it("records vad.turnOpened at confirmed speech, vad.turnEnded at the VAD's end, then capture.turnSettled", async () => {
    await mount();
    await act(async () => { controller.listen("ayah"); });
    // Nothing yet: arming the detector is not the detector hearing speech.
    expect(instrumented).toEqual([]);
    await reciteThenPause();
    expect(kinds()).toEqual(["vad.turnOpened", "vad.turnEnded"]);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });

    expect(submitted).toHaveLength(1);
    expect(kinds()).toEqual(["vad.turnOpened", "vad.turnEnded", "capture.turnSettled"]);
    for (const entry of instrumented) expect(entry.attemptId).toBe(submitted[0].turnId);

    const [opened, ended, settled] = instrumented;
    expect(opened.details).toMatchObject({ scope: "ayah" });
    expect(opened.details.msSinceArmed).toEqual(expect.any(Number));
    expect(opened.details.noiseFloor).toEqual(expect.any(Number));
    expect(ended.details).toMatchObject({ scope: "ayah", vadEndReason: "silence" });
    expect(ended.details.voicedMs as number).toBeGreaterThanOrEqual(400);
    expect(ended.details.silenceMs as number).toBeGreaterThan(0);
    expect(settled.details).toMatchObject({
      scope: "ayah",
      endReason: "silence",
      settledBy: "recorder-stop",
      submitted: true,
      chunkCount: 2,
      mimeType: "audio/webm",
    });
    expect(settled.details.bytes).toBe(submitted[0].blob.size);
    expect(settled.details.flushMs as number).toBeGreaterThanOrEqual(0);
  });

  it("marks a speechless safety-cap turn as max-turn-no-speech and settles it unsubmitted", async () => {
    await mount();
    await act(async () => { controller.listen("ayah"); });
    await act(async () => { vi.advanceTimersByTime(46_000); });
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });

    expect(submitted).toHaveLength(0);
    expect(kinds()).toEqual(["vad.turnEnded", "capture.turnSettled"]);
    expect(instrumented[0].details).toMatchObject({ vadEndReason: "max-turn-no-speech" });
    expect(instrumented[1].details).toMatchObject({ endReason: "abandoned", submitted: false });
  });

  it("records an interrupted turn as settled-unsubmitted with no VAD end, and reports whether a turn was open", async () => {
    await mount();
    await act(async () => { controller.listen("ayah"); });
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(800); });
    latest().slice();
    let closed: boolean | undefined;
    await act(async () => { closed = controller.interrupt(); });
    expect(closed).toBe(true);
    // A second interruption finds no open turn.
    await act(async () => { closed = controller.interrupt(); });
    expect(closed).toBe(false);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });

    expect(submitted).toHaveLength(0);
    expect(kinds()).toEqual(["vad.turnOpened", "capture.turnSettled"]);
    expect(instrumented[1].details).toMatchObject({
      endReason: "interrupt",
      submitted: false,
      settledBy: "recorder-stop",
    });
  });

  it("records a recorder that never reports as settled by the flush timeout", async () => {
    await mount();
    await act(async () => { controller.listen("ayah"); });
    latest().slice();
    await act(async () => { controller.finish(); });
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(submitted).toHaveLength(1);
    const settled = instrumented.find((entry) => entry.kind === "capture.turnSettled");
    expect(settled?.details).toMatchObject({ endReason: "manual", settledBy: "flush-timeout", submitted: true });
  });

  it("carries only schema-listed numeric/enum fields and never audio bytes", async () => {
    await mount();
    await act(async () => { controller.listen("ayah"); });
    await reciteThenPause();
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
    for (const entry of instrumented) {
      const allowed = Object.keys(INSTRUMENTATION_SCHEMA[entry.kind as keyof typeof INSTRUMENTATION_SCHEMA]);
      for (const [key, value] of Object.entries(entry.details)) {
        expect(allowed).toContain(key);
        expect(["number", "string", "boolean", "undefined"]).toContain(typeof value);
      }
    }
    const serialized = JSON.stringify(instrumented);
    expect(serialized).not.toContain("SILENT");
  });

  it("captures identically with no instrumentation callback (ordinary session)", async () => {
    withInstrument = false;
    await mount();
    await act(async () => { controller.listen("ayah"); });
    await reciteThenPause();
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(submitted).toHaveLength(1);
    expect(submitted[0].reason).toBe("silence");
    expect(instrumented).toEqual([]);
  });
});
