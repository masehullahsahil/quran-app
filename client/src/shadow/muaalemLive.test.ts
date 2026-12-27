import { describe, expect, it } from "vitest";
import { createMuaalemListener, type HearAnswer, type HearInput } from "./muaalemLive";
import { createResampler, MODEL_RATE, toBase64 } from "./resample";

const AT = { surah: 1, ayah: 2, totalWords: 4, fromWord: 1 };
const nothing: HearAnswer = { totalWords: 4, answers: [], words: [], heardMs: 0, computeMs: 5 };
const second = (rate = 16_000) => new Float32Array(rate);
const samplesIn = (input: HearInput) => atob(input.pcm16Base64).length / 2;

function setup(answer: (input: HearInput) => HearAnswer | Promise<HearAnswer> = () => nothing) {
  const asked: HearInput[] = [];
  let clock = 0;
  const listener = createMuaalemListener(async (input) => { asked.push(input); return answer(input); }, () => clock);
  return { asked, listener, at: (ms: number) => { clock = ms; } };
}

describe("asking Muaalem while someone recites", () => {
  it("sends sound every half second and never two requests at once", async () => {
    let release = () => {};
    const { asked, listener } = setup(() => new Promise((resolve) => { release = () => resolve(nothing); }));
    listener.start("turn-0001", AT, 16_000);
    listener.audio("turn-0001", new Float32Array(4_000));
    expect(asked).toHaveLength(0);
    listener.audio("turn-0001", second());
    listener.audio("turn-0001", second());
    listener.audio("turn-0001", second());
    expect(asked).toHaveLength(1);
    release();
    await new Promise((resolve) => { setTimeout(resolve); });
    expect(asked).toHaveLength(2);
    // Everything that gathered while it waited goes together.
    expect(samplesIn(asked[1])).toBe(32_000);
  });

  it("notes a mistake, times it from the end of the word, and ends the turn once", async () => {
    const { asked, listener, at } = setup((input) => (input.ended ? {
      ...nothing,
      answers: [
        { rule: "ikhfa, held but clear", word: 2, right: false },
        { rule: "vowels", word: 2, right: null },
        { rule: "madd, before a hamza", word: 3, right: false },
        { rule: "shaddah", word: 3, right: true },
      ],
      words: [{ word: 2, startMs: 200, endMs: 600 }, { word: 3, startMs: 700, endMs: 900 }],
    } : nothing));
    listener.start("turn-0001", AT, 16_000);
    at(1_000);
    listener.audio("turn-0001", second());
    at(1_400);
    const take = await listener.end("turn-0001");
    expect(take!.notes).toEqual([{
      id: "ikhfa, held but clear:2", rule: "ghunnah", detail: "ikhfa, held but clear", wordIndex: 2,
      state: "confirmed", atMs: expect.closeTo(1_400, -1), wordsLater: 1,
    }]);
    expect(take!.throughWord).toBe(3);
    // The filter holds back the last millisecond.
    expect(take!.lateMs).toEqual([expect.closeTo(800, -1), expect.closeTo(500, -1)]);
    expect(asked.map((input) => input.ended)).toEqual([false, true]);
  });

  it("gives no answer for a take the server lost part of, or whose words are numbered differently", async () => {
    for (const answer of [() => Promise.reject(new Error("502")), () => ({ ...nothing, totalWords: 5 })]) {
      const { listener } = setup(answer);
      listener.start("turn-0001", AT, 16_000);
      listener.audio("turn-0001", second());
      expect(await listener.end("turn-0001")).toBeNull();
    }
  });
});

describe("staff withdrawing a take", () => {
  const settle = () => new Promise((resolve) => { setTimeout(resolve); });

  it("sends no more sound, only word to forget the take unheard", async () => {
    let release = () => {};
    const { asked, listener } = setup((input) => (input.dropped ? nothing : new Promise((resolve) => { release = () => resolve(nothing); })));
    listener.start("turn-0001", AT, 16_000);
    listener.audio("turn-0001", second());
    listener.audio("turn-0001", second()); // waiting behind the first
    listener.stop();
    listener.audio("turn-0001", second());
    release();
    await settle();
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({ dropped: true, ended: false });
    expect(samplesIn(asked[1])).toBe(0);
    expect(await listener.end("turn-0001")).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("holds when the take has ended and its last sound is still being sent", async () => {
    for (const seconds of [1, 25]) {
      const releases: (() => void)[] = [];
      const { asked, listener } = setup(() => new Promise((resolve) => { releases.push(() => resolve(nothing)); }));
      listener.start("turn-0001", AT, 16_000);
      listener.audio("turn-0001", second());
      for (let i = 0; i < seconds; i += 1) listener.audio("turn-0001", second());
      const take = listener.end("turn-0001");
      releases[0]();
      await settle();
      const before = asked.length;
      listener.stop();
      for (let i = 1; i < 6; i += 1) { releases[i]?.(); await settle(); }
      expect(await take).toBeNull();
      expect(asked.slice(before).map(samplesIn).every((samples) => samples === 0)).toBe(true);
      // The last request had gone, or the server was told to forget it. Never both.
      expect(asked.filter((input) => input.ended || input.dropped)).toHaveLength(1);
    }
  });

  it("asks nothing at all when nothing had been sent", async () => {
    const { asked, listener } = setup();
    listener.start("turn-0001", AT, 16_000);
    listener.audio("turn-0001", new Float32Array(4_000));
    listener.stop();
    await settle();
    expect(asked).toEqual([]);
  });
});

describe("turning microphone sound into what the model wants", () => {
  const tone = (hz: number, rate: number) => Float32Array.from({ length: rate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
  const loudness = (samples: Int16Array) => Math.sqrt(samples.reduce((sum, one) => sum + (one / 32_767) ** 2, 0) / samples.length);

  it("keeps speech, drops what would fold down into it, and does not depend on block size", () => {
    for (const rate of [48_000, 44_100, 16_000]) {
      const whole = createResampler(rate).add(tone(1_000, rate));
      expect(Math.abs(whole.length - MODEL_RATE)).toBeLessThan(50);
      expect(loudness(whole)).toBeCloseTo(0.354, 2);
      const resampler = createResampler(rate);
      const blocks: number[] = [];
      const sound = tone(1_000, rate);
      for (let at = 0; at < sound.length; at += 128) blocks.push(...Array.from(resampler.add(sound.subarray(at, at + 128))));
      expect(blocks).toHaveLength(whole.length);
      expect(Math.max(...blocks.map((one, i) => Math.abs(one - whole[i])))).toBeLessThanOrEqual(1);
    }
    expect(loudness(createResampler(48_000).add(tone(11_000, 48_000)))).toBeLessThan(0.01);
  });

  it("packs 16-bit samples as they are", () => {
    expect(toBase64([Int16Array.of(1, -1)])).toBe(btoa("\x01\x00\xff\xff"));
  });
});
