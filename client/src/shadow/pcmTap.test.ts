import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShadowController, type ShadowWorker } from "./shadowController";
import { createShadowTap, type ShadowAudioSource } from "./shadowTap";
import type { TilawaRequest } from "./tilawa.worker";
import { attachPcm } from "./pcmTap";

/** One graph node: it hears only while the microphone is connected to it. */
class FakeNode {
  connect = vi.fn((next: unknown) => next);
  disconnect = vi.fn();
}
class FakeProcessor extends FakeNode {
  onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null = null;
}
class FakeWorkletNode extends FakeNode {
  port: { onmessage: ((event: { data: Float32Array }) => void) | null } = { onmessage: null };
}

/** A microphone and an audio context whose worklet arrives when the test says so. */
function fakeAudio() {
  const connected = new Set<unknown>();
  const block = new Float32Array(4);
  let finish = { resolve: () => {}, reject: (_: Error) => {} };
  const addModule = vi.fn(() => new Promise<void>((resolve, reject) => { finish = { resolve, reject }; }));
  const context = {
    sampleRate: 16_000,
    destination: new FakeNode(),
    audioWorklet: { addModule },
    createGain: () => Object.assign(new FakeNode(), { gain: { value: 1 } }),
    createScriptProcessor: () => new FakeProcessor(),
  };
  const source = {
    connect: (node: unknown) => { connected.add(node); return node; },
    disconnect: (node: unknown) => { connected.delete(node); },
  };
  return {
    audio: { context, source } as unknown as ShadowAudioSource,
    addModule,
    connected,
    settle: async (how: "loads" | "fails") => {
      if (how === "loads") finish.resolve(); else finish.reject(new Error("offline"));
      await new Promise((resolve) => setTimeout(resolve));
    },
    /** The learner makes a sound. Lost unless something is connected and listening. */
    say: (value: number) => {
      block.fill(value);
      for (const node of Array.from(connected)) {
        if (node instanceof FakeProcessor) node.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } });
        if (node instanceof FakeWorkletNode) node.port.onmessage?.({ data: block.slice() });
      }
    },
  };
}

beforeEach(() => { vi.stubGlobal("AudioWorkletNode", FakeWorkletNode); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("copying the microphone for the shadow listener", () => {
  it("hears the opening of the first take while the worklet is still loading", async () => {
    const { audio, say, settle } = fakeAudio();
    const heard: number[] = [];
    const attached = attachPcm(audio, (samples) => heard.push(samples[0]));
    say(1);
    say(2);
    await settle("loads");
    say(3);
    const stopped = (await attached)();
    say(4); // the block being filled when the take ended
    await stopped;
    say(5);
    expect(heard).toEqual([1, 2, 3, 4]);
  });

  it("passes that opening on to Tilawa, from the first sound of the turn", async () => {
    const { audio, say, settle } = fakeAudio();
    const sent: TilawaRequest[] = [];
    const worker: ShadowWorker = { postMessage: (message) => sent.push(message), onmessage: null, onerror: null, terminate: () => {} };
    const tap = createShadowTap();
    const controller = createShadowController({
      tap, supported: true, createWorker: () => worker, attachPcm, onChange: () => {},
      lesson: () => ({ surah: 1, ayah: 2, totalWords: 4, fromWord: 1 }),
    });
    controller.load();
    tap.emit({ type: "turn-opened", turnId: "t1", scope: "ayah", audio });
    tap.emit({ type: "turn-armed", turnId: "t1", replayMs: 0 });
    say(1);
    say(2);
    await settle("loads");
    say(3);
    tap.emit({ type: "turn-closed", turnId: "t1", submitted: true });
    say(4);
    await new Promise((resolve) => setTimeout(resolve));
    say(5);
    expect(sent.map((message) => (message.type === "audio" ? message.samples[0] : message.type)))
      .toEqual(["load", "start", 1, 2, 3, 4, "end"]);
    controller.dispose();
  });

  it("waits long enough for a block at a headset's 16 kHz", async () => {
    const { audio, say } = fakeAudio();
    const heard: number[] = [];
    const stop = await attachPcm(audio, (samples) => heard.push(samples[0]));
    const stopped = stop();
    await new Promise((resolve) => setTimeout(resolve, (4096 / 16_000) * 1_000));
    say(1);
    await stopped;
    expect(heard).toEqual([1]);
  });

  it("does not wait for ever when the microphone closed with the take", async () => {
    const { audio, connected } = fakeAudio();
    const stop = await attachPcm(audio, () => {});
    await stop();
    expect(connected.size).toBe(0);
  });

  it("uses the worklet from the next turn on, fetched once", async () => {
    const { audio, addModule, connected, say, settle } = fakeAudio();
    const first = await attachPcm(audio, () => {});
    await settle("loads");
    await first();
    expect(connected.size).toBe(0);

    const heard: number[] = [];
    const second = await attachPcm(audio, (samples) => heard.push(samples[0]));
    expect(Array.from(connected)[0]).toBeInstanceOf(FakeWorkletNode);
    say(5);
    const stopped = second();
    say(6);
    await stopped;
    say(7);
    expect(heard).toEqual([5, 6]);
    expect(addModule).toHaveBeenCalledTimes(1);
  });

  it("still hears the learner when the worklet cannot be fetched, and tries again next turn", async () => {
    const { audio, addModule, say, settle } = fakeAudio();
    const first = await attachPcm(audio, () => {});
    await settle("fails");
    await first();
    const heard: number[] = [];
    await attachPcm(audio, (samples) => heard.push(samples[0]));
    say(7);
    expect(heard).toEqual([7]);
    expect(addModule).toHaveBeenCalledTimes(2);
  });
});
