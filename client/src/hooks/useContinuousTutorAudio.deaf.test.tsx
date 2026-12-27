/**
 * @vitest-environment happy-dom
 *
 * A microphone that looks healthy and sends nothing.
 *
 * Phone report, 26 Dec: "Mic: live, no signal 3s. Mic reopened: 8. Loudest
 * 0.000, needs 0.016", nothing sent, and the screen still said Listening. The
 * microphone had worked earlier in the lesson, so each dead replacement was read
 * as a quiet room.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useContinuousTutorAudio, type ContinuousTutorAudio, type FinalisedTurn } from "./useContinuousTutorAudio";

/** "room" is a working microphone nobody is speaking into. "nothing" is exact zeros. */
type Sound = "nothing" | "room" | "voice";
type Microphone = { sound: Sound; stopped: boolean; asked: unknown };
let microphones: Microphone[];
/** What the next microphones carry, in order. A working room after that. */
let next: Sound[];

class FakeRecorder {
  static isTypeSupported(type: string) { return type === "audio/webm"; }
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["AUDIO"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}
class FakeAnalyser {
  fftSize = 1024;
  smoothingTimeConstant = 0;
  constructor(private microphone: Microphone) {}
  getByteTimeDomainData(buffer: Uint8Array) {
    const swing = this.microphone.sound === "voice" ? 28 : 0;
    for (let i = 0; i < buffer.length; i += 1) buffer[i] = 128 + (i % 2 ? swing : -swing);
  }
  getFloatTimeDomainData(buffer: Float32Array) {
    buffer.fill({ nothing: 0, room: 0.0005, voice: 0.2 }[this.microphone.sound]);
  }
  disconnect() {}
}
class FakeAudioContext {
  state = "running";
  microphone: Microphone | null = null;
  createMediaStreamSource(stream: { microphone: Microphone }) { this.microphone = stream.microphone; return { connect() {}, disconnect() {} }; }
  createAnalyser() { return new FakeAnalyser(this.microphone!); }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}

let controller: ContinuousTutorAudio;
let submitted: FinalisedTurn[];
let root: Root;
function Harness() {
  controller = useContinuousTutorAudio({ onTurn: (turn) => submitted.push(turn) });
  return null;
}

const current = () => microphones[microphones.length - 1];
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const listening = () => controller.state === "learner-listening" || controller.state === "learner-speaking";
/** Ordinary use: the learner is heard on this microphone. */
async function speak() {
  current().sound = "voice";
  await wait(1_000);
  current().sound = "room";
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  microphones = [];
  next = [];
  submitted = [];
  Object.defineProperty(window, "MediaRecorder", { value: FakeRecorder, configurable: true, writable: true });
  (window as unknown as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true, writable: true,
    value: {
      getUserMedia: async ({ audio }: { audio: unknown }) => {
        const microphone: Microphone = { sound: next.shift() ?? "room", stopped: false, asked: audio };
        microphones.push(microphone);
        const track = { readyState: "live", muted: false, stop() { microphone.stopped = true; } };
        return { microphone, getTracks: () => [track] };
      },
    },
  });
  root = createRoot(document.createElement("div"));
  await act(async () => { root.render(<Harness />); });
  await act(async () => { await controller.start(); });
  await act(async () => { controller.listen("ayah"); });
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

/** The learner was heard, and then the microphone went dead. */
async function goDead(replacements: Sound[]) {
  await speak();
  await wait(1_900);
  expect(submitted).toHaveLength(1);
  await act(async () => { controller.setChecking(false); controller.listen("ayah"); });
  await wait(500);
  next = replacements;
  current().sound = "nothing";
}

describe("a microphone that worked and then went dead", () => {
  it("is replaced until one carries sound, and the learner is then heard", async () => {
    await goDead(["nothing", "nothing", "room"]);
    await wait(12_000);
    expect(microphones).toHaveLength(4);
    expect(listening()).toBe(true);
    await speak();
    await wait(1_900);
    expect(submitted).toHaveLength(2);
    expect(microphones.filter((microphone) => !microphone.stopped)).toHaveLength(1);
  });

  it("stops saying Listening when none of them does, and says why", async () => {
    await goDead(Array(9).fill("nothing"));
    await wait(15_000);
    expect(controller.state).toBe("paused");
    expect(controller.cannotHear).toBe(true);
    // The first, and three replacements: not one after another for ever.
    expect(microphones).toHaveLength(4);

    next = ["room"];
    await act(async () => { controller.resume(); });
    expect(controller.cannotHear).toBe(false);
    await act(async () => { controller.listen("ayah"); });
    await wait(500);
    await speak();
    await wait(1_900);
    expect(submitted).toHaveLength(2);
  });

  it("asks once, last, without the phone's call-style echo cancelling", async () => {
    await goDead(Array(3).fill("nothing"));
    await wait(15_000);
    expect(microphones.map(({ asked }) => asked)).toEqual([true, true, true, { echoCancellation: false }]);
  });

  it("is noticed again when a replacement works for a while and then dies too", async () => {
    await goDead(["room", "room"]);
    await wait(4_000);
    expect(microphones).toHaveLength(2);
    current().sound = "nothing";
    await wait(12_000);
    expect(microphones).toHaveLength(3);
    expect(listening()).toBe(true);
  });
});

describe("a device that sends exact silence when the room is quiet", () => {
  it("is left alone once it has been heard on both sides of such a silence", async () => {
    await goDead(["room"]);
    await wait(4_000);
    // The replacement is quiet for a while, and then the learner recites.
    current().sound = "nothing";
    await wait(5_000);
    current().sound = "voice";
    await wait(1_000);
    current().sound = "nothing";
    await wait(1_900);
    expect(submitted).toHaveLength(2);
    await act(async () => { controller.setChecking(false); controller.listen("ayah"); });
    await wait(8_000);
    expect(microphones).toHaveLength(2);
    expect(listening()).toBe(true);
  });
});
