/** Microphone sound at 16 kHz and 16 bits, block by block, as the model wants it. Pure. */
export const MODEL_RATE = 16_000;

/** Zero crossings of the filter kept on each side. More is sharper and slower. */
const REACH = 16;

export type Resampler = { add: (samples: Float32Array) => Int16Array };

/** Filters before it thins out, or hiss above 8 kHz would fold down into the letters. */
export function createResampler(sampleRate: number): Resampler {
  const step = sampleRate / MODEL_RATE;
  const cutoff = Math.min(1, 1 / step);
  const reach = Math.ceil(REACH / cutoff);
  let kept: Float32Array = new Float32Array(reach);
  /** Where the next output sample sits in `kept`. */
  let at = reach;

  const weight = (offset: number) => {
    const x = Math.PI * offset * cutoff;
    const sinc = x === 0 ? 1 : Math.sin(x) / x;
    return Math.abs(offset) >= reach ? 0 : cutoff * sinc * (0.5 + 0.5 * Math.cos((Math.PI * offset) / reach));
  };

  return {
    add(samples) {
      const all = new Float32Array(kept.length + samples.length);
      all.set(kept);
      all.set(samples, kept.length);
      const out: number[] = [];
      for (; at + reach < all.length; at += step) {
        let sum = 0;
        for (let i = Math.ceil(at - reach); i <= at + reach; i += 1) sum += (all[i] ?? 0) * weight(i - at);
        out.push(Math.round(Math.max(-1, Math.min(1, sum)) * 32_767));
      }
      const from = Math.max(0, Math.floor(at) - reach);
      kept = all.slice(from);
      at -= from;
      return Int16Array.from(out);
    },
  };
}

export function toBase64(blocks: readonly Int16Array[]): string {
  let binary = "";
  for (const block of blocks) {
    const bytes = new Uint8Array(block.buffer, block.byteOffset, block.byteLength);
    for (let i = 0; i < bytes.length; i += 8_192) binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + 8_192)));
  }
  return btoa(binary);
}
