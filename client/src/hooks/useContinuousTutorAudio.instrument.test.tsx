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
import type { ShadowCaptureEvent } from "@/shadow/shadowTap";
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
const micInput: { speech: boolean; amplitude?: number } = { speech: false };

class FakeAnalyser {
  fftSize = 1024;
  smoothingTimeConstant = 0.6;
  getByteTimeDomainData(buffer: Uint8Array) {
    if (micInput.speech) {
      // Alternating ±28 around the 128 zero line: RMS ≈ 0.22, well above the
      // 0.08 speech threshold, well below clipping. `amplitude` overrides it
      // so a test can shape a rising onset or a fading tail.
      const amplitude = micInput.amplitude ?? 28;
      for (let i = 0; i < buffer.length; i += 1) buffer[i] = i % 2 === 0 ? 128 - amplitude : 128 + amplitude;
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
let shadow: ShadowCaptureEvent[] | null = null;

const onInstrument: CaptureInstrumentFn = (kind, details, ids) => {
  instrumented.push({ kind, details, attemptId: ids.attemptId });
};

function Harness() {
  controller = useContinuousTutorAudio({
    onTurn: (turn) => submitted.push(turn),
    onInstrument: withInstrument ? onInstrument : undefined,
    onShadowCapture: shadow ? (event) => shadow!.push(event) : undefined,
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
  micInput.amplitude = undefined;
  withInstrument = true;
  shadow = null;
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
    // A manual close is only an attempt when the learner was heard.
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(800); });
    micInput.speech = false;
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

/**
 * Dec 12 real-device failures: after an ayah advance the app said "I couldn't
 * match that" while the learner was silent. The tail of the teacher's own
 * voice opened a learner turn the moment the microphone re-opened. These pin
 * the capture-side rules: playback never counts as learner evidence, and a
 * turn with no learner speech is never submitted.
 */
describe("the app's own audio is never a learner turn", () => {
  /** The app spoke and stopped; the orchestrator re-opens the microphone. */
  /**
   * The app spoke and stopped; the orchestrator re-opens the microphone.
   * With `echo`, the app's sound is still in the room through the beat
   * before the microphone opens — which is what a real tail is: the
   * speaker's output outlasting the reported end of playback.
   */
  async function afterPlayback(scope: "ayah" | "word" = "ayah", echo?: number) {
    await act(async () => { controller.holdForPlayback("coach"); });
    if (echo !== undefined) { micInput.speech = true; micInput.amplitude = echo; }
    await act(async () => { vi.advanceTimersByTime(1_200); });
    await act(async () => { controller.releasePlayback(); });
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { controller.listen(scope); });
  }

  it("drops an echo tail after playback: silence that follows is never submitted", async () => {
    await mount();
    await afterPlayback("ayah", 28);
    // The last syllable of "Good, continue" is still leaving the speaker.
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(450); });
    micInput.speech = false;
    latest().slice();
    // Then the learner, who has not started yet, is silent for a long time.
    await act(async () => { vi.advanceTimersByTime(6_000); });

    expect(kinds()).not.toContain("vad.turnOpened");
    expect(kinds()).not.toContain("vad.turnEnded");
    expect(submitted).toHaveLength(0);
    expect(controller.state).toBe("learner-listening");
  });

  it("still hears the learner who recites after the echo has gone", async () => {
    await mount();
    await afterPlayback("ayah", 28);
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(300); });
    micInput.speech = false;
    await act(async () => { vi.advanceTimersByTime(600); });
    await reciteThenPause();
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });

    expect(submitted).toHaveLength(1);
    expect(submitted[0].reason).toBe("silence");
    const ended = instrumented.find((entry) => entry.kind === "vad.turnEnded");
    // Only the learner's second of speech was counted, not the echo before it.
    expect(ended?.details.voicedMs as number).toBeLessThanOrEqual(1_050);
  });

  it("never clips a learner who answers the instant the microphone opens", async () => {
    await mount();
    await afterPlayback("word");
    // The learner says the word straight away: sound from the first frame,
    // longer than any playback tail.
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(900); });
    micInput.speech = false;
    latest().slice();
    await act(async () => { vi.advanceTimersByTime(1_500); });
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });

    expect(submitted).toHaveLength(1);
    expect(submitted[0].scope).toBe("word");
    const ended = instrumented.find((entry) => entry.kind === "vad.turnEnded");
    // Every frame of the answer reached the detector, including the ones
    // measured while it was deciding whether the sound was an echo.
    expect(ended?.details.voicedMs as number).toBeGreaterThanOrEqual(850);
  });

  it("arms at once when the microphone opens with no recent playback", async () => {
    await mount();
    await act(async () => { controller.listen("ayah"); });
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(kinds()).toContain("vad.turnOpened");
  });

  it("never submits a manual close with no learner speech", async () => {
    await mount();
    await act(async () => { controller.listen("ayah"); });
    latest().slice();
    await act(async () => { controller.finish(); });
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(2_000); });

    expect(submitted).toHaveLength(0);
    const settled = instrumented.find((entry) => entry.kind === "capture.turnSettled");
    expect(settled?.details).toMatchObject({ endReason: "abandoned", submitted: false });
  });

  it("never submits a manual close during the echo drain", async () => {
    await mount();
    await afterPlayback();
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(200); });
    await act(async () => { controller.finish(); });
    micInput.speech = false;
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(submitted).toHaveLength(0);
  });

  it("submits nothing across a pause and a resume with no speech", async () => {
    await mount();
    await afterPlayback();
    await act(async () => { vi.advanceTimersByTime(400); });
    await act(async () => { controller.pause(); });
    expect(controller.state).toBe("paused");
    // The learner's room is noisy while they are away: nothing is captured.
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(3_000); });
    micInput.speech = false;
    await act(async () => { controller.listen("ayah"); });
    expect(FakeRecorder.instances).toHaveLength(1);
    await act(async () => { controller.resume(); });
    await act(async () => { controller.listen("ayah"); });
    // Back, but silent: the turn stays open and nothing is sent.
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(submitted).toHaveLength(0);
    expect(kinds()).not.toContain("vad.turnOpened");
    expect(controller.state).toBe("learner-listening");
  });
});

/**
 * Codex P1 on #149: the echo drain must not swallow a short answer. A learner
 * who says one short word straight after "Now you say it" and then pauses is
 * the case a word correction exists for.
 */
describe("short answers during the echo drain", () => {
  /** As above: with `echo`, the app's sound is still in the room at the open. */
  async function afterPlayback(scope: "ayah" | "word", echo?: number) {
    await act(async () => { controller.holdForPlayback("coach"); });
    if (echo !== undefined) { micInput.speech = true; micInput.amplitude = echo; }
    await act(async () => { vi.advanceTimersByTime(1_200); });
    await act(async () => { controller.releasePlayback(); });
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { controller.listen(scope); });
  }
  async function shape(steps: Array<[number | null, number]>) {
    for (const [amplitude, ms] of steps) {
      micInput.speech = amplitude !== null;
      micInput.amplitude = amplitude ?? undefined;
      await act(async () => { vi.advanceTimersByTime(ms); });
    }
    micInput.speech = false;
    micInput.amplitude = undefined;
  }
  const ended = () => instrumented.find((entry) => entry.kind === "vad.turnEnded");

  it("detects and submits a short word said right after playback, then a pause", async () => {
    await mount();
    await afterPlayback("word");
    // A beat, then "rabbi" — shorter than any echo cap — then silence.
    await shape([[null, 150], [28, 450], [null, 1_500]]);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ scope: "word", reason: "silence" });
    // Every frame of the word from its onset reached the detector.
    expect(ended()?.details.voicedMs as number).toBeGreaterThanOrEqual(400);
  });

  it("detects a short word that starts on the very first frame and rises like speech", async () => {
    await mount();
    await afterPlayback("word");
    // Sounding as the microphone opens, but rising from its onset: a word,
    // not a fading tail.
    await shape([[6, 50], [14, 50], [28, 400], [null, 1_500]]);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });

    expect(submitted).toHaveLength(1);
    expect(submitted[0].scope).toBe("word");
    expect(ended()?.details.voicedMs as number).toBeGreaterThanOrEqual(400);
  });

  it("keeps the onset of a short ayah answer that follows a brief pause", async () => {
    await mount();
    await afterPlayback("ayah");
    await shape([[null, 200], [28, 500], [null, 2_500]]);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(submitted).toHaveLength(1);
    expect(ended()?.details.voicedMs as number).toBeGreaterThanOrEqual(450);
  });

  it("still drops a fading echo tail that was sounding as the microphone opened", async () => {
    await mount();
    await afterPlayback("word", 28);
    // Loudest on the first frame, fading away, then silence.
    await shape([[28, 150], [20, 150], [12, 150], [null, 5_000]]);
    expect(kinds()).not.toContain("vad.turnOpened");
    expect(submitted).toHaveLength(0);
    expect(controller.state).toBe("learner-listening");
  });

  it("still drops a flat echo tail followed by silence", async () => {
    await mount();
    await afterPlayback("ayah", 28);
    await shape([[28, 450], [null, 6_000]]);
    expect(kinds()).not.toContain("vad.turnOpened");
    expect(submitted).toHaveLength(0);
  });

  it("does not clip an immediate longer answer", async () => {
    await mount();
    await afterPlayback("ayah");
    await shape([[28, 1_500], [null, 2_200]]);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(submitted).toHaveLength(1);
    expect(ended()?.details.voicedMs as number).toBeGreaterThanOrEqual(1_450);
  });

  it("hears a word that follows an echo tail after a short gap", async () => {
    await mount();
    await afterPlayback("word", 28);
    // The tail fades, a breath, then the word — before the drain's quiet
    // window would have closed.
    await shape([[28, 200], [null, 200], [28, 450], [null, 1_500]]);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(submitted).toHaveLength(1);
    const voiced = ended()?.details.voicedMs as number;
    expect(voiced).toBeGreaterThanOrEqual(400);
    // The tail itself was not counted.
    expect(voiced).toBeLessThan(600);
  });
});

/**
 * PR #149 review: page audio and the orchestrator's own playback can overlap,
 * and either can stop first. Capture resumes only once both have ended.
 */
describe("overlapping app and page audio", () => {
  const recorderCount = () => FakeRecorder.instances.length;

  it("page audio stopping first does not reopen the mic while the teacher is still speaking", async () => {
    await mount();
    await act(async () => { controller.holdForPlayback("coach"); });
    await act(async () => { controller.setPageAudio(true); });
    await act(async () => { vi.advanceTimersByTime(800); });
    // The learner's reciter button audio ends; the teacher is still talking.
    await act(async () => { controller.setPageAudio(false); });
    expect(controller.state).toBe("app-speaking");
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { controller.listen("ayah"); });
    expect(recorderCount()).toBe(0);

    // The teacher finishes: now, and only now, the room is quiet.
    await act(async () => { controller.releasePlayback(); });
    expect(controller.state).toBe("waiting");
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { controller.listen("ayah"); });
    expect(recorderCount()).toBe(1);
    expect(controller.state).toBe("learner-listening");
  });

  it("the teacher finishing first does not reopen the mic while page audio is still playing", async () => {
    await mount();
    await act(async () => { controller.holdForPlayback("qari"); });
    await act(async () => { controller.setPageAudio(true); });
    await act(async () => { vi.advanceTimersByTime(800); });
    await act(async () => { controller.releasePlayback(); });
    expect(controller.state).toBe("qari-playing");
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { controller.listen("word"); });
    expect(recorderCount()).toBe(0);

    await act(async () => { controller.setPageAudio(false); });
    expect(controller.state).toBe("waiting");
    await act(async () => { controller.listen("word"); });
    expect(recorderCount()).toBe(1);
  });

  it("a qari step stays held when overlapping page audio ends during it", async () => {
    await mount();
    await act(async () => { controller.setPageAudio(true); });
    await act(async () => { controller.holdForPlayback("qari"); });
    await act(async () => { controller.setPageAudio(false); });
    expect(controller.state).toBe("qari-playing");
    await act(async () => { controller.listen("ayah"); });
    expect(recorderCount()).toBe(0);
  });

  it("a pause clears the orchestrator's hold so a resumed lesson can listen", async () => {
    await mount();
    await act(async () => { controller.holdForPlayback("coach"); });
    await act(async () => { controller.pause(); });
    await act(async () => { controller.resume(); });
    expect(controller.state).toBe("waiting");
    await act(async () => { controller.listen("ayah"); });
    expect(recorderCount()).toBe(1);
  });
});

/**
 * The Codex P1 weak spot: a steady-volume short word that starts on the very
 * first frame after the microphone re-opens. The room is watched in the beat
 * between playback ending and the microphone opening; a tail is the app's
 * sound still going through that beat, so a word after a quiet beat is the
 * learner even at a steady level.
 */
describe("a steady short word on the first frame after the mic reopens", () => {
  async function afterPlayback(scope: "ayah" | "word", echo?: number) {
    await act(async () => { controller.holdForPlayback("coach"); });
    if (echo !== undefined) { micInput.speech = true; micInput.amplitude = echo; }
    await act(async () => { vi.advanceTimersByTime(1_200); });
    await act(async () => { controller.releasePlayback(); });
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { controller.listen(scope); });
  }
  async function shape(steps: Array<[number | null, number]>) {
    for (const [amplitude, ms] of steps) {
      micInput.speech = amplitude !== null;
      micInput.amplitude = amplitude ?? undefined;
      await act(async () => { vi.advanceTimersByTime(ms); });
    }
    micInput.speech = false;
    micInput.amplitude = undefined;
  }
  const ended = () => instrumented.find((entry) => entry.kind === "vad.turnEnded");

  it("is detected and submitted when the room was quiet before the mic opened", async () => {
    await mount();
    await afterPlayback("word");
    // Flat, short, and sounding from the first frame — then a pause.
    await shape([[28, 450], [null, 1_500]]);
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ scope: "word", reason: "silence" });
    expect(ended()?.details.voicedMs as number).toBeGreaterThanOrEqual(400);
  });

  it("still drops a fading echo that was sounding through the beat before the mic opened", async () => {
    await mount();
    await afterPlayback("word", 28);
    await shape([[28, 100], [18, 150], [10, 150], [null, 5_000]]);
    expect(kinds()).not.toContain("vad.turnOpened");
    expect(submitted).toHaveLength(0);
  });

  it("keeps silence after an ayah advance quiet: a steady tail through the open, then nothing", async () => {
    await mount();
    await afterPlayback("ayah", 28);
    await shape([[28, 450], [null, 8_000]]);
    expect(kinds()).not.toContain("vad.turnOpened");
    expect(submitted).toHaveLength(0);
    expect(controller.state).toBe("learner-listening");
  });

  /**
   * The one case volume cannot separate: a steady word that begins *while*
   * the app's tail is still in the room, merged with it into one flat sound
   * under the echo cap. The level trace of "tail, then word" is identical to
   * "a slightly longer tail", so any rule that kept the word would also keep
   * the tail — and submitting a tail is the silence loop (an Arabic-language
   * teacher line can even transcribe as Arabic words and come back uncertain).
   * So it is deliberately not counted, and the behaviour is bounded and safe:
   *  - no submission (no request reaches the trusted route);
   *  - therefore no uncertain speech and no position move (pinned at page
   *    level in Home.handsfree "a short word blended into the echo");
   *  - the turn stays open in the same scope, with one recorder;
   *  - the recording keeps every byte from the moment the mic opened;
   *  - the learner's repeat is heard and submitted, with that recording.
   */
  it("blended steady short word during echo: not submitted, recording retained, repeat submitted", async () => {
    await mount();
    await afterPlayback("word", 28);
    latest().slice();
    await shape([[28, 450], [null, 1_500]]);
    expect(submitted).toHaveLength(0);
    expect(kinds()).not.toContain("vad.turnOpened");
    expect(controller.state).toBe("learner-listening");
    expect(FakeRecorder.instances).toHaveLength(1);

    // The learner, hearing nothing, says it again: heard, and the one
    // recording holds both.
    await shape([[28, 450], [null, 1_500]]);
    latest().slice();
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(submitted).toHaveLength(1);
    expect(submitted[0].scope).toBe("word");
    expect(FakeRecorder.instances).toHaveLength(1);
    expect(await submitted[0].blob.text()).toContain("SILENT-SLICE");
  });
});

/**
 * Codex on #149: releasing the microphone or the lesson must forget the last
 * playback. Otherwise a stop-and-quick-restart reads the new session's first
 * sounds as the old session's playback tail and swallows them.
 */
describe("a restart forgets the previous session's playback", () => {
  async function playedThenReleased() {
    await act(async () => { controller.holdForPlayback("coach"); });
    await act(async () => { vi.advanceTimersByTime(1_000); });
    await act(async () => { controller.releasePlayback(); });
    await act(async () => { vi.advanceTimersByTime(200); });
  }
  async function learnerSaysAWordAtTheOpen(scope: "word" | "ayah") {
    // The new lesson's room is already sounding — the learner has begun —
    // and runs straight on into a short, steady word as the mic opens.
    micInput.speech = true;
    await act(async () => { vi.advanceTimersByTime(200); });
    await act(async () => { controller.listen(scope); });
    await act(async () => { vi.advanceTimersByTime(450); });
    micInput.speech = false;
    await act(async () => { vi.advanceTimersByTime(1_500); });
    latest().finish();
    await act(async () => { vi.advanceTimersByTime(10); });
  }

  it("stop and a quick restart: no drain, the first word of the new session is heard", async () => {
    await mount();
    await playedThenReleased();
    await act(async () => { controller.stop(); });
    await act(async () => { await controller.start(); });
    await learnerSaysAWordAtTheOpen("word");

    expect(submitted).toHaveLength(1);
    const opened = instrumented.find((entry) => entry.kind === "vad.turnOpened");
    // Armed at once: the detector heard the word from its first frames.
    expect(opened?.details.msSinceArmed as number).toBeLessThanOrEqual(200);
  });

  it("Restart after a lost session on the kept microphone: no drain either", async () => {
    await mount();
    await playedThenReleased();
    await act(async () => { controller.markSessionLost(); });
    await act(async () => { await controller.start(); });
    expect(controller.state).toBe("waiting");
    await learnerSaysAWordAtTheOpen("word");

    expect(submitted).toHaveLength(1);
  });

  it("an ordinary reopen after playback still drains", async () => {
    await mount();
    await playedThenReleased();
    await learnerSaysAWordAtTheOpen("word");
    // The same sound, with the app's playback just ended and the room loud
    // through the open, is the bounded tail case: not submitted.
    expect(submitted).toHaveLength(0);
  });
});

describe("the staff shadow's view of a turn", () => {
  it("is told when it opened, when the learner could be heard, and when it closed", async () => {
    shadow = [];
    await mount();
    await act(async () => { controller.listen("ayah"); });
    const turnId = controller.turnId;
    await reciteThenPause();
    expect(shadow.map((event) => event.type)).toEqual(["turn-opened", "turn-armed", "turn-closed"]);
    expect(shadow.every((event) => event.turnId === turnId)).toBe(true);
    expect(shadow[0]).toMatchObject({ scope: "ayah" });
    // The microphone already open, never a second one.
    expect((shadow[0] as { audio: unknown }).audio).not.toBeNull();
  });
});
