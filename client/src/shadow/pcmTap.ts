/** The browser side of `public/audio-worklets/pcm-tap.js`. */
import type { AttachPcm } from "./shadowController";
import { PCM_TAP_PATH } from "./tilawaAssets";

export function shadowSupported(): boolean {
  return typeof Worker === "function" && typeof WebAssembly === "object"
    && typeof AudioWorkletNode === "function" && typeof AudioContext === "function" && "audioWorklet" in AudioContext.prototype;
}

/** Longer than any block takes to fill. After it, the microphone has closed and no more will come. */
const LAST_BLOCK_MS = 150;

type OnSamples = (samples: Float32Array) => void;
/** A node that copies what it hears, and how to make it stop. */
type Tap = { node: AudioNode; stop: () => void };

const worklets = new WeakMap<AudioContext, "loading" | "ready">();

/** Fetches the worklet for later turns. A failed fetch is tried again next turn. */
function prepareWorklet(context: AudioContext) {
  if (worklets.has(context)) return;
  worklets.set(context, "loading");
  context.audioWorklet.addModule(PCM_TAP_PATH).then(
    () => { worklets.set(context, "ready"); },
    () => { worklets.delete(context); },
  );
}

function workletTap(context: AudioContext, onSamples: OnSamples): Tap {
  const node = new AudioWorkletNode(context, "pcm-tap");
  node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => onSamples(data);
  return { node, stop: () => { node.port.onmessage = null; } };
}

/** Deprecated, and on the main thread, but built in: it hears from the moment it is connected. */
function builtInTap(context: AudioContext, onSamples: OnSamples): Tap {
  const node = context.createScriptProcessor(4096, 1, 1);
  // The browser reuses the block, so it is copied. The output is left silent.
  node.onaudioprocess = ({ inputBuffer }) => onSamples(inputBuffer.getChannelData(0).slice());
  return { node, stop: () => { node.onaudioprocess = null; } };
}

/**
 * Connected before this function first waits for anything, because the learner
 * may already be reciting. Each lesson has its own audio context and the worklet
 * is fetched once for each, so the first turn cannot use it: waiting for it lost
 * the opening of the take. That turn keeps the built-in tap to its end, as
 * changing over part way could drop or repeat sound.
 *
 * Sound arrives in blocks, so stopping waits for the one being filled. It holds
 * the end of the take, which is where a word's ending is heard.
 */
export const attachPcm: AttachPcm = async ({ context, source }, onSamples) => {
  prepareWorklet(context);
  let blockArrived = () => {};
  const tap = (worklets.get(context) === "ready" ? workletTap : builtInTap)(context, (samples) => {
    onSamples(samples);
    blockArrived();
  });
  // Some browsers only run a node that reaches the output. The gain is zero, so
  // nobody hears it.
  const silence = context.createGain();
  silence.gain.value = 0;
  source.connect(tap.node);
  tap.node.connect(silence).connect(context.destination);
  const release = () => {
    tap.stop();
    try {
      source.disconnect(tap.node);
      tap.node.disconnect();
      silence.disconnect();
    } catch { /* the lesson has already closed the microphone */ }
  };
  return () => new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      release();
      resolve();
    };
    const timer = setTimeout(finish, LAST_BLOCK_MS);
    blockArrived = finish;
  });
};
