/**
 * @vitest-environment happy-dom
 *
 * The coaching-voice providers: language reaches the voice, Quran never does,
 * and a missing voice shows the sentence instead of borrowing another
 * language's mouth.
 *
 * The contract under test is key-only: a request names an allowlisted locale
 * key, never text. There is no parameter that could carry Quranic Arabic into
 * a synthesiser, and the tests below prove the old raw-text door is gone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BrowserCoachSpeechProvider,
  COACH_PROSODY,
  createCoachSpeechProvider,
  detectCoachSpeechCapabilities,
  normalizeForSpeech,
  rankCoachVoices,
  ServerNeuralCoachSpeechProvider,
  getLastNeuralDiagnostic,
  type CoachSpeechTextResolver,
} from "./coachSpeechProvider";
import type { SpeechLike } from "./coachSpeech";
import type { CoachSpeechRequest } from "@shared/coachSpeech";
import { SUPPORTED_LANGUAGE_CODES } from "@shared/languages";

const spoken: { text: string; lang: string; rate: number }[] = [];
let voices: { lang: string; name: string }[] = [];

class FakeUtterance {
  voice: unknown = null;
  lang = "";
  rate = 1;
  pitch = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

const synthesis: SpeechLike = {
  speak: (utterance) => {
    spoken.push({ text: utterance.text, lang: utterance.lang, rate: utterance.rate });
    utterance.onend?.();
  },
  cancel: () => {},
  getVoices: () => voices as unknown as SpeechSynthesisVoice[],
};

/** A tiny stand-in for the locale pack: keys resolve, params interpolate. */
const STRINGS: Record<string, Record<string, string>> = {
  en: {
    "tutor.wordMissed": "You missed one word. Listen.",
    "tutor.hintGiven": "Start from {word}.",
    "feedback.coachGoodSpoken": "Good attempt. {nextStep}",
    "feedback.coachPerfectSpoken": "Every expected word was recognised. {nextStep}",
    "feedback.focusedInvalidNextStep": "Try the marked word on its own first.",
  },
  ur: {
    "tutor.wordMissed": "آپ ایک لفظ بھول گئے۔ سنیں۔",
  },
};

const resolveText: CoachSpeechTextResolver = (key, params, language) => {
  const template = STRINGS[language]?.[key] ?? STRINGS.en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : `{${name}}`,
  );
};

const browser = () => new BrowserCoachSpeechProvider(synthesis, resolveText);

beforeEach(() => {
  spoken.length = 0;
  voices = [
    { lang: "en-US", name: "Robotic English" },
    { lang: "en-US", name: "English Natural Voice" },
    { lang: "ur-PK", name: "Urdu Voice" },
  ];
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
});

/** `speak()` is deferred to a separate task; let it run. */
function flushSpeak() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function audioHarness() {
  return {
    src: "",
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    onended: null as (() => void) | null,
    onerror: null as (() => void) | null,
  };
}

describe("language selection reaches the speech provider", () => {
  it("speaks Urdu coaching in an Urdu voice when the learner chose Urdu", async () => {
    const provider = browser();
    const outcome = await provider.speak({ messageKey: "tutor.wordMissed", language: "ur" });
    await flushSpeak();

    expect(outcome.spoken).toBe(true);
    expect(spoken).toHaveLength(1);
    expect(spoken[0].lang).toBe("ur-PK");
    expect(spoken[0].text).toBe("آپ ایک لفظ بھول گئے۔ سنیں۔");
  });

  it("switching language changes the coaching speech language", async () => {
    const provider = browser();
    await provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();
    await provider.speak({ messageKey: "tutor.wordMissed", language: "ur" });
    await flushSpeak();

    expect(spoken.map((s) => s.lang)).toEqual(["en-US", "ur-PK"]);
  });

  it("interpolates an allowlisted param key-reference into the resolved sentence", async () => {
    const provider = browser();
    await provider.speak({
      messageKey: "feedback.coachGoodSpoken",
      params: { nextStep: { key: "feedback.focusedInvalidNextStep" } },
      language: "en",
    });
    await flushSpeak();

    expect(spoken[0].text).toBe("Good attempt. Try the marked word on its own first.");
  });

  it("refuses a raw string smuggled through params — Quran cannot enter that way", async () => {
    const provider = browser();
    // There is no string-typed param slot: this cast models a caller trying
    // to interpolate a Quran word as `nextStep`.
    const outcome = await provider.speak({
      messageKey: "feedback.coachGoodSpoken",
      params: { nextStep: "رَبِّ" } as never,
      language: "en",
    });
    await flushSpeak();

    expect(outcome).toEqual({ spoken: false, reason: "not-speakable" });
    expect(spoken).toEqual([]);
  });

  it("refuses a param key-reference outside the param allowlist", async () => {
    const provider = browser();
    // `tutor.hintGiven` interpolates a Quran word and is display-only: even
    // as a key reference it may not enter speech.
    const outcome = await provider.speak({
      messageKey: "feedback.coachGoodSpoken",
      params: { nextStep: { key: "tutor.hintGiven" } },
      language: "en",
    });
    await flushSpeak();

    expect(outcome).toEqual({ spoken: false, reason: "not-speakable" });
    expect(spoken).toEqual([]);
  });
});

describe("Quran text can never enter synthetic speech", () => {
  it("has no text parameter: a smuggled text property is ignored, the key is spoken", async () => {
    const provider = browser();
    const outcome = await provider.speak({
      messageKey: "tutor.wordMissed",
      // Quran smuggled in as if the old raw-text API still existed.
      text: "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ",
      language: "en",
    } as unknown as CoachSpeechRequest);
    await flushSpeak();

    expect(outcome.spoken).toBe(true);
    expect(spoken).toHaveLength(1);
    // The provider read the key, not the smuggled text.
    expect(spoken[0].text).toBe("You missed one word. Listen.");
    expect(spoken[0].text).not.toContain("بِسْمِ");
  });

  it("refuses a key that is not on the allowlist", async () => {
    const provider = browser();
    const outcome = await provider.speak({
      // tutor.hintGiven interpolates a Quran word and is deliberately not speakable.
      messageKey: "tutor.hintGiven",
      params: { word: "رَبِّ" },
      language: "en",
    });
    await flushSpeak();

    expect(outcome).toEqual({ spoken: false, reason: "not-speakable" });
    expect(spoken).toEqual([]);
  });

  it("refuses the neural path for a non-allowlisted key too", async () => {
    const provider = new ServerNeuralCoachSpeechProvider({
      enabled: true,
      endpoint: "/api/coach-speech",
      languages: ["en"],
    });
    const outcome = await provider.speak({
      messageKey: "tutor.hintGiven",
      params: { word: "رَبِّ" },
      language: "en",
    });

    expect(outcome).toEqual({ spoken: false, reason: "not-speakable" });
  });

  it("refuses a key that resolves to nothing rather than synthesising nothing", async () => {
    const provider = browser();
    const outcome = await provider.speak({ messageKey: "tutor.wordMissed", language: "ps" });
    await flushSpeak();

    // No Pashto voice on this platform: shown, not spoken in another language.
    expect(outcome.spoken).toBe(false);
    expect(spoken).toEqual([]);
  });

  it("the neural request carries the key, never text", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
    });
    const audio = audioHarness();
    const provider = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["ur"] },
      fetchImpl as unknown as typeof fetch,
      () => audio as never,
    );
    const pending = provider.speak({
      messageKey: "tutor.wordMissed",
      params: { nextStep: { key: "feedback.focusedInvalidNextStep" } },
      language: "ur",
    });
    await flushSpeak();
    audio.onended?.();
    await pending;

    const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string);
    expect(body).toEqual({
      messageKey: "tutor.wordMissed",
      language: "ur",
      params: { nextStep: { key: "feedback.focusedInvalidNextStep" } },
    });
    expect(body).not.toHaveProperty("text");
  });
});

describe("a language with no voice fails safely to visual text", () => {
  it("reports no-voice for Pashto when the platform carries none", async () => {
    const provider = browser();
    let utteranceEndFired = false;
    const outcome = await provider.speak(
      { messageKey: "tutor.wordMissed", language: "ps" },
      { onUtteranceEnd: () => { utteranceEndFired = true; } },
    );
    await flushSpeak();

    // The promise resolving is the lesson's continue-signal (onDone fired
    // inside); nothing was spoken in another language.
    expect(outcome).toEqual({ spoken: false, reason: "no-voice" });
    expect(utteranceEndFired).toBe(false);
    expect(spoken).toEqual([]);
  });

  it("never substitutes an English voice for Pashto", () => {
    // The strict rule, at the ranking layer: English voices are filtered out
    // before naturalness is even considered.
    expect(rankCoachVoices(voices as SpeechSynthesisVoice[], "ps")).toEqual([]);
  });
});

describe("cancel settles a pending speak", () => {
  it("a cancelled voice resolves as not-spoken instead of hanging", async () => {
    let captured: FakeUtterance | null = null;
    const hanging: SpeechLike = {
      // Never fires onend: the platform swallowed the utterance.
      speak: (utterance) => { captured = utterance as FakeUtterance; },
      cancel: () => {},
      getVoices: () => voices as unknown as SpeechSynthesisVoice[],
    };
    const provider = new BrowserCoachSpeechProvider(hanging, resolveText);
    const pending = provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();
    expect(captured).not.toBeNull();

    provider.cancel();
    const outcome = await pending;
    expect(outcome).toEqual({ spoken: false, reason: "provider-unavailable" });
  });
});

describe("natural voice selection", () => {
  it("prefers a natural-sounding voice within the same language", () => {
    const ranked = rankCoachVoices(voices as SpeechSynthesisVoice[], "en");
    expect(ranked.map((v) => v.name)).toEqual(["English Natural Voice", "Robotic English"]);
  });

  it("keeps Dari inside Persian voices", () => {
    const persian = [
      { lang: "en-US", name: "English Natural Voice" },
      { lang: "fa-IR", name: "Persian Voice" },
    ];
    expect(rankCoachVoices(persian as SpeechSynthesisVoice[], "fa-AF").map((v) => v.lang)).toEqual(["fa-IR"]);
  });
});

describe("prosody", () => {
  it("reads instruction slightly slower than conversation, never dragging", async () => {
    const provider = browser();
    await provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();

    expect(spoken[0].rate).toBe(COACH_PROSODY.en.rate);
    expect(spoken[0].rate).toBeGreaterThanOrEqual(0.9);
    expect(spoken[0].rate).toBeLessThanOrEqual(1);
  });
});

describe("punctuation normalisation", () => {
  it("turns dot-dot-dot and dashes into pauses instead of spoken words", () => {
    expect(normalizeForSpeech("Listen…  then repeat")).toBe("Listen, then repeat");
    expect(normalizeForSpeech("Well... now — recite")).toBe("Well, now , recite");
    expect(normalizeForSpeech("Good!!  Continue??")).toBe("Good! Continue?");
  });
});

describe("the server neural provider", () => {
  it("reports unavailable until an endpoint is configured — no credentials anywhere", () => {
    const unconfigured = new ServerNeuralCoachSpeechProvider({ enabled: false });
    expect(unconfigured.canSpeak("en")).toBe(false);
    const noEndpoint = new ServerNeuralCoachSpeechProvider({ enabled: true });
    expect(noEndpoint.canSpeak("en")).toBe(false);
  });

  it("asks once for a voice the server does not have, and keeps asking for one that only failed", async () => {
    for (const [error, requests] of [["neural_voice_not_configured", 1], ["neural_voice_unavailable", 2]] as const) {
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error }), { status: 501 }));
      const provider = new ServerNeuralCoachSpeechProvider(
        { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] }, fetchImpl as unknown as typeof fetch,
      );
      for (let line = 0; line < 2; line += 1) {
        if (!provider.canSpeak("en")) continue;
        const outcome = await provider.speak({ messageKey: "handsfree.carryOn", language: "en" });
        expect(outcome).toEqual({ spoken: false, reason: "provider-unavailable" });
      }
      expect(fetchImpl).toHaveBeenCalledTimes(requests);
      expect(getLastNeuralDiagnostic()).toMatchObject({ outcome: "fetch-not-ok-501", error });
    }
  });

  it("speaks through the same-origin endpoint and reports the utterance end", async () => {
    const audio = audioHarness();
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
    });
    const provider = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["ur"] },
      fetchImpl as unknown as typeof fetch,
      () => audio as never,
    );
    let ended: string | null = null;
    const pending = provider.speak(
      { messageKey: "tutor.wordMissed", language: "ur" },
      { onUtteranceEnd: (reason) => { ended = reason; } },
    );
    await flushSpeak();
    audio.onended?.();
    const outcome = await pending;

    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/coach-speech",
      expect.objectContaining({ method: "POST" }),
    );
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string);
    expect(body).toEqual({ messageKey: "tutor.wordMissed", language: "ur" });
    expect(ended).toBe("end");
    expect(outcome).toEqual({ spoken: true, voiceLang: "ur" });
  });

  it("calls the default fetch with the global object as `this` (Chrome rejects a detached fetch)", async () => {
    const audio = audioHarness();
    const originalFetch = globalThis.fetch;
    let calls = 0;
    // Stands in for the native fetch: it throws unless called with the
    // global object as `this`, exactly as Chrome does for a detached
    // reference ("Illegal invocation", real-device badge 2026-11-14).
    function nativeLikeFetch(this: unknown) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      calls += 1;
      return Promise.resolve({
        ok: true,
        blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
      });
    }
    (globalThis as { fetch: unknown }).fetch = nativeLikeFetch as unknown as typeof fetch;
    try {
      const provider = new ServerNeuralCoachSpeechProvider(
        { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
        undefined,
        () => audio as never,
      );
      const pending = provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
      await flushSpeak();
      audio.onended?.();
      const outcome = await pending;

      expect(calls).toBe(1);
      expect(outcome).toEqual({ spoken: true, voiceLang: "en" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("falls through to the browser voice when the endpoint fails", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false });
    const neural = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      fetchImpl as unknown as typeof fetch,
      () => audioHarness() as never,
    );
    const composite = createCoachSpeechProvider({
      synthesis,
      resolveText,
      providers: [neural, new BrowserCoachSpeechProvider(synthesis, resolveText)],
    });
    const outcome = await composite.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();

    expect(outcome.spoken).toBe(true);
    expect(spoken).toHaveLength(1);
    expect(spoken[0].lang).toBe("en-US");
  });
});

describe("neural provider Web Audio unlock (autoplay policy)", () => {
  /** Minimal AudioContext stand-in: resume() flips state to running. */
  function audioContextHarness() {
    const source = {
      buffer: null as unknown,
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as (() => void) | null,
    };
    const ctx = {
      state: "suspended" as string,
      resume: vi.fn().mockImplementation(function (this: { state: string }) {
        this.state = "running";
        return Promise.resolve();
      }.bind({ state: "suspended" })),
      decodeAudioData: vi.fn().mockResolvedValue({}),
      createBufferSource: vi.fn().mockReturnValue(source),
      destination: {},
    };
    // Bind resume to mutate ctx.state
    ctx.resume = vi.fn().mockImplementation(() => {
      ctx.state = "running";
      return Promise.resolve();
    });
    return { ctx: ctx as unknown as AudioContext, source };
  }

  it("unlockAudio creates and resumes an AudioContext on the user gesture", () => {
    const { ctx } = audioContextHarness();
    const AudioContextStub = vi.fn().mockReturnValue(ctx);
    vi.stubGlobal("AudioContext", AudioContextStub);
    try {
      const provider = new ServerNeuralCoachSpeechProvider(
        { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
        vi.fn() as unknown as typeof fetch,
        () => audioHarness() as never,
      );
      provider.unlockAudio();
      expect(AudioContextStub).toHaveBeenCalled();
      expect(ctx.resume).toHaveBeenCalled();
      expect(ctx.state).toBe("running");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("speak() plays through Web Audio when unlocked — no per-play gesture needed", async () => {
    const { ctx, source } = audioContextHarness();
    const AudioContextStub = vi.fn().mockReturnValue(ctx);
    vi.stubGlobal("AudioContext", AudioContextStub);
    try {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
      });
      const createAudio = vi.fn(() => audioHarness() as never);
      const provider = new ServerNeuralCoachSpeechProvider(
        { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
        fetchImpl as unknown as typeof fetch,
        createAudio,
      );
      provider.unlockAudio();
      let ended: string | null = null;
      const pending = provider.speak(
        { messageKey: "tutor.wordMissed", language: "en" },
        { onUtteranceEnd: (reason) => { ended = reason; } },
      );
      await flushSpeak();
      await flushSpeak();
      // Web Audio path: decode + buffer source, NOT the <audio> element.
      expect(ctx.decodeAudioData).toHaveBeenCalled();
      expect(ctx.createBufferSource).toHaveBeenCalled();
      expect(source.start).toHaveBeenCalled();
      expect(createAudio).not.toHaveBeenCalled();
      source.onended?.();
      const outcome = await pending;
      expect(ended).toBe("end");
      expect(outcome).toEqual({ spoken: true, voiceLang: "en" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("speak() falls back to the <audio> element when not unlocked", async () => {
    const audio = audioHarness();
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
    });
    const provider = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      fetchImpl as unknown as typeof fetch,
      () => audio as never,
    );
    // No unlockAudio() call: the AudioContext path is unavailable.
    const pending = provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();
    expect(audio.play).toHaveBeenCalled();
    audio.onended?.();
    const outcome = await pending;
    expect(outcome).toEqual({ spoken: true, voiceLang: "en" });
  });

  it("cancel() stops an in-flight Web Audio source", async () => {
    const { ctx, source } = audioContextHarness();
    const AudioContextStub = vi.fn().mockReturnValue(ctx);
    vi.stubGlobal("AudioContext", AudioContextStub);
    try {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
      });
      const provider = new ServerNeuralCoachSpeechProvider(
        { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
        fetchImpl as unknown as typeof fetch,
        () => audioHarness() as never,
      );
      provider.unlockAudio();
      const pending = provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
      await flushSpeak();
      await flushSpeak();
      provider.cancel();
      expect(source.stop).toHaveBeenCalled();
      const outcome = await pending;
      expect(outcome.spoken).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/* Phone test, 23 Dec: fetch 200, 15.9 KB, "web-audio-failed-provider-unavailable".
   That one label covered a sentence the learner stopped and audio that would not
   play, and a real failure went straight to the phone's own voice. */
describe("neural provider when Web Audio does not play the sentence", () => {
  type Graph = { state: string; currentTime: number; resume: () => Promise<void>; decodeAudioData: unknown; createBufferSource: () => unknown; destination: object };
  const request = { messageKey: "tutor.wordMissed", language: "en" } as const;

  function rig(graph: Partial<Graph> = {}) {
    const source = { buffer: null as unknown, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
    const ctx: Graph = {
      state: "running", currentTime: 0, resume: vi.fn(async () => { ctx.state = "running"; }),
      decodeAudioData: vi.fn(async () => ({ duration: 2 })), createBufferSource: () => source, destination: {}, ...graph,
    };
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));
    const element = audioHarness();
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(["audio"], { type: "audio/mpeg" }) }));
    const provider = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] }, fetchImpl as unknown as typeof fetch, () => element as never,
    );
    provider.unlockAudio();
    return { ctx, source, element, provider };
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("calls a sentence that was stopped cancelled, not failed, and does not play it another way", async () => {
    const { provider, element, source } = rig();
    const pending = provider.speak(request);
    await vi.waitFor(() => expect(source.start).toHaveBeenCalled());
    provider.cancel();
    expect((await pending).spoken).toBe(false);
    expect(getLastNeuralDiagnostic()).toMatchObject({ outcome: "cancelled", error: expect.stringMatching(/^stopped while playing/) });
    expect(element.play).not.toHaveBeenCalled();
  });

  it("plays the same audio through the element when it cannot be decoded, and says why", async () => {
    const { provider, element } = rig({ decodeAudioData: vi.fn(async () => { throw new DOMException("no", "EncodingError"); }) });
    const pending = provider.speak(request);
    await vi.waitFor(() => expect(element.play).toHaveBeenCalled());
    element.onended?.();
    expect(await pending).toEqual({ spoken: true, voiceLang: "en" });
    expect(getLastNeuralDiagnostic()).toMatchObject({
      outcome: "element-spoken-after-web-audio-failed", error: "web audio failed while decoding: EncodingError",
    });
  });

  it("closes the audio graph when the lesson ends, and opens another on the next press", async () => {
    const close = vi.fn(async () => {});
    const { provider, source, ctx } = rig({ close } as never);
    provider.releaseAudio();
    expect(close).toHaveBeenCalledTimes(1);
    ctx.state = "running";
    provider.unlockAudio();
    expect(AudioContext).toHaveBeenCalledTimes(2);
    const pending = provider.speak(request);
    await vi.waitFor(() => expect(source.start).toHaveBeenCalled());
    source.onended?.();
    expect((await pending).spoken).toBe(true);
  });

  it("understands an iPhone that answers the decoding through callbacks only", async () => {
    const { provider, source } = rig({
      decodeAudioData: (_bytes: ArrayBuffer, done: (buffer: unknown) => void) => { setTimeout(() => done({ duration: 2 }), 1); },
    });
    const pending = provider.speak(request);
    await vi.waitFor(() => expect(source.start).toHaveBeenCalled());
    source.onended?.();
    expect(await pending).toEqual({ spoken: true, voiceLang: "en" });
  });

  it("wakes an interrupted audio graph before giving up on it", async () => {
    const { provider, source, ctx } = rig();
    ctx.state = "interrupted";
    const pending = provider.speak(request);
    await vi.waitFor(() => expect(source.start).toHaveBeenCalled());
    source.onended?.();
    expect((await pending).spoken).toBe(true);
  });

  it.each([
    ["near its start, by playing it the other way", 0.2, true],
    ["after most of it, by going on", 1.5, false],
  ])("does not wait for a sentence the phone stopped %s", async (_name, reached, otherWay) => {
    const { provider, source, ctx, element } = rig({ resume: async () => {} });
    const pending = provider.speak(request);
    await vi.waitFor(() => expect(source.start).toHaveBeenCalled());
    ctx.currentTime = reached;
    ctx.state = "interrupted";
    if (otherWay) {
      await vi.waitFor(() => expect(element.play).toHaveBeenCalled(), { timeout: 3_000 });
      element.onended?.();
    }
    expect((await pending).spoken).toBe(true);
    expect(source.stop).toHaveBeenCalled();
    expect(element.play).toHaveBeenCalledTimes(otherWay ? 1 : 0);
  });
});

describe("the composite provider", () => {
  it("prefers the configured neural voice over the browser's", async () => {
    const audio = audioHarness();
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
    });
    const neural = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      fetchImpl as unknown as typeof fetch,
      () => audio as never,
    );
    const composite = createCoachSpeechProvider({
      providers: [neural, new BrowserCoachSpeechProvider(synthesis, resolveText)],
    });
    const pending = composite.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();
    audio.onended?.();
    const outcome = await pending;

    expect(outcome).toEqual({ spoken: true, voiceLang: "en" });
    expect(spoken).toEqual([]); // the browser synthesiser was never touched
  });
  it("forwards unlockAudio() to providers that support it", () => {
    const neural = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      vi.fn() as unknown as typeof fetch,
      () => audioHarness() as never,
    );
    const unlockSpy = vi.spyOn(neural, "unlockAudio");
    const composite = createCoachSpeechProvider({
      synthesis,
      resolveText,
      providers: [neural, new BrowserCoachSpeechProvider(synthesis, resolveText)],
    });
    composite.unlockAudio?.();
    expect(unlockSpy).toHaveBeenCalled();
  });

  it("cancels every provider without one trapping the others", () => {
    const good = browser();
    const bad = { ...good, cancel: () => { throw new Error("boom"); } } as never;
    const composite = createCoachSpeechProvider({ providers: [bad, good] });
    expect(() => composite.cancel()).not.toThrow();
  });

  it("reports each provider attempt in order, so callers can arm provider-appropriate liveness checks", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false });
    const neural = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      fetchImpl as unknown as typeof fetch,
      () => audioHarness() as never,
    );
    const composite = createCoachSpeechProvider({
      providers: [neural, new BrowserCoachSpeechProvider(synthesis, resolveText)],
    });
    const attempts: string[] = [];
    const pending = composite.speak(
      { messageKey: "tutor.wordMissed", language: "en" },
      { onProviderAttempt: (providerId) => { attempts.push(providerId); } },
    );
    await flushSpeak();
    await pending;

    // Neural first; the browser attempt only starts after the neural one fails.
    expect(attempts).toEqual(["server-neural", "browser"]);
  });
});

describe("capability detection", () => {
  it("reports per-language availability honestly", () => {
    const capabilities = detectCoachSpeechCapabilities(synthesis, { enabled: false }, SUPPORTED_LANGUAGE_CODES);
    const byLang = Object.fromEntries(capabilities.map((c) => [c.language, c]));
    expect(byLang.en.browser.available).toBe(true);
    expect(byLang.en.browser.bestVoiceName).toBe("English Natural Voice");
    expect(byLang.ps.browser.available).toBe(false);
    expect(byLang.ps.browser.bestVoiceName).toBeNull();
    expect(byLang.ur.neural.configured).toBe(false);
  });
});

describe("playback never mutates learner Quran state", () => {
  it("the provider interface exposes no recitation state at all", async () => {
    // Structural: the provider can only speak keys it is given and cancel.
    // It holds no session, no word index, no ayah reference — there is
    // nothing for playback to mutate.
    const provider = createCoachSpeechProvider({ synthesis, resolveText });
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(provider))).not.toContain("recitation");
    const outcome = await provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();
    expect(outcome.spoken).toBe(true);
    expect(spoken).toHaveLength(1);
  });
});

describe("a neural request cancelled while its fetch is in flight", () => {
  /** A fetch that resolves only when told to, ignoring its abort signal. */
  function gatedFetch() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const signals: (AbortSignal | undefined)[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      await gate;
      return { ok: true, status: 200, blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })) };
    });
    return { fetchImpl: fetchImpl as unknown as typeof fetch, release, signals };
  }

  it("cancel(): the fetch is aborted and the late response never plays", async () => {
    const audio = audioHarness();
    const createAudio = vi.fn(() => audio as never);
    const { fetchImpl, release, signals } = gatedFetch();
    const provider = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      fetchImpl,
      createAudio,
    );
    const pending = provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
    await flushSpeak();
    provider.cancel();
    expect(signals[0]?.aborted).toBe(true);
    release();
    const outcome = await pending;
    expect(outcome.spoken).toBe(false);
    expect(createAudio).not.toHaveBeenCalled();
    expect(audio.play).not.toHaveBeenCalled();
  });

  it("the caller's abort signal: same, and a newer request is left alone", async () => {
    const audio = audioHarness();
    const createAudio = vi.fn(() => audio as never);
    const { fetchImpl, release } = gatedFetch();
    const provider = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      fetchImpl,
      createAudio,
    );
    const controller = new AbortController();
    const pending = provider.speak({ messageKey: "tutor.wordMissed", language: "en" }, { signal: controller.signal });
    await flushSpeak();
    controller.abort();
    release();
    expect((await pending).spoken).toBe(false);
    expect(audio.play).not.toHaveBeenCalled();
  });

  it("Web Audio: a decode that finishes after cancel() never starts the source", async () => {
    let finishDecode!: () => void;
    const source = { buffer: null as unknown, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null };
    const ctx = {
      state: "running",
      resume: vi.fn(),
      decodeAudioData: vi.fn(() => new Promise((resolve) => { finishDecode = () => resolve({}); })),
      createBufferSource: vi.fn(() => source),
      destination: {},
    };
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));
    try {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        blob: () => Promise.resolve(new Blob(["audio"], { type: "audio/mpeg" })),
      });
      const provider = new ServerNeuralCoachSpeechProvider(
        { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
        fetchImpl as unknown as typeof fetch,
        () => audioHarness() as never,
      );
      provider.unlockAudio();
      const pending = provider.speak({ messageKey: "tutor.wordMissed", language: "en" });
      await flushSpeak();
      expect(ctx.decodeAudioData).toHaveBeenCalled();
      provider.cancel();
      finishDecode();
      expect((await pending).spoken).toBe(false);
      await flushSpeak();
      expect(source.start).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("composite: a cancelled neural attempt does not fall through to the browser voice", async () => {
    const { fetchImpl, release } = gatedFetch();
    const neural = new ServerNeuralCoachSpeechProvider(
      { enabled: true, endpoint: "/api/coach-speech", languages: ["en"] },
      fetchImpl,
      () => audioHarness() as never,
    );
    const composite = createCoachSpeechProvider({
      providers: [neural, new BrowserCoachSpeechProvider(synthesis, resolveText)],
    });
    const attempts: string[] = [];
    const pending = composite.speak(
      { messageKey: "tutor.wordMissed", language: "en" },
      { onProviderAttempt: (id) => { attempts.push(id); } },
    );
    await flushSpeak();
    composite.cancel();
    release();
    expect((await pending).spoken).toBe(false);
    expect(attempts).toEqual(["server-neural"]);
    expect(spoken).toEqual([]);
  });
});
