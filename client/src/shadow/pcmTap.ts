/** The browser side of `public/audio-worklets/pcm-tap.js`. */
import type { AttachPcm } from "./shadowController";
import { PCM_TAP_PATH } from "./tilawaAssets";

export function shadowSupported(): boolean {
  return typeof Worker === "function" && typeof WebAssembly === "object"
    && typeof AudioWorkletNode === "function" && typeof AudioContext === "function" && "audioWorklet" in AudioContext.prototype;
}

const loaded = new WeakMap<AudioContext, Promise<void>>();

export const attachPcm: AttachPcm = async ({ context, source }, onSamples) => {
  let ready = loaded.get(context);
  if (!ready) {
    ready = context.audioWorklet.addModule(PCM_TAP_PATH);
    loaded.set(context, ready);
  }
  await ready;
  const tap = new AudioWorkletNode(context, "pcm-tap");
  tap.port.onmessage = ({ data }: MessageEvent<Float32Array>) => onSamples(data);
  // Some browsers only run a node that reaches the output. The gain is zero, so
  // nobody hears it.
  const silence = context.createGain();
  silence.gain.value = 0;
  source.connect(tap);
  tap.connect(silence).connect(context.destination);
  return () => {
    tap.port.onmessage = null;
    try {
      source.disconnect(tap);
      tap.disconnect();
      silence.disconnect();
    } catch { /* the lesson has already closed the microphone */ }
  };
};
