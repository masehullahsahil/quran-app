/**
 * @vitest-environment happy-dom
 *
 * The microphone must never open over the app's own audio.
 *
 * The orchestrator holds the microphone closed while the teacher speaks or a
 * trusted recording plays, then re-opens it. Two backstops exist for audio
 * that never reports finishing — a recording that plays past
 * `playbackTimeoutMs`, and a synthesiser voice that never fires `onend`. Both
 * resolve the step so the lesson is not stuck forever. The defect these pin:
 * resolving the step is not the same as stopping the audio. Before the fix,
 * the timeout fired, the orchestrator moved on, the microphone re-opened 350ms
 * later — and the recording/utterance kept playing into it. The learner's next
 * turn then contained the app's own audio, transcribed as though the learner
 * had said it: recognition went unreliable right after Tutor speech, and a
 * qari recording of the expected ayah could even align strongly enough to
 * advance the lesson on evidence the learner never produced.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTutorPlaybackOrchestrator, SILENT_TTS_CHECK_MS, type TutorPlaybackInput } from "./useTutorPlaybackOrchestrator";
import { HANDS_FREE_TIMING, type HandsFreePlan } from "@/lib/handsFreePlan";

/* -------------------------------------------------------------- the fakes */

const events: string[] = [];

/**
 * A recording that starts but only ends when the test says so — a long ayah,
 * or a stalled element. `play()` resolves (playback began); `onended` fires
 * only when `finish()` is called.
 */
class NeverEndingAudio {
  static instances: NeverEndingAudio[] = [];
  src = "";
  currentTime = 0;
  paused = true;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { NeverEndingAudio.instances.push(this); }
  play() {
    this.paused = false;
    events.push("audio-play");
    return playBehavior === "reject" ? Promise.reject(new Error("play failed"))
      : playBehavior === "hang" ? new Promise<void>(() => {})
      : Promise.resolve();
  }
  pause() {
    this.paused = true;
    events.push("audio-pause");
  }
  removeAttribute() { events.push("audio-src-removed"); }
  load() { events.push("audio-load"); }
  finish() { this.paused = true; this.onended?.(); }
}

/** What the next `play()` call does: starts, rejects, or never settles. */
let playBehavior: "start" | "reject" | "hang" = "start";

class FakeUtterance {
  voice: unknown = null;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

/** A voice that never reports finishing: `speak` never calls `onend`. */
const silentSynthesis = {
  speak: () => { events.push("synth-speak"); },
  cancel: () => { events.push("synth-cancel"); },
  getVoices: () => [{ lang: "en-US", name: "Test English" }],
};

/* ------------------------------------------------------------------ setup */

let root: Root | null = null;
let container: HTMLDivElement | null = null;
/** The real `fetch`, saved so the coach-speech stub below can be removed. */
let realFetch: typeof fetch | undefined;

function baseInput(overrides: Partial<TutorPlaybackInput> = {}): TutorPlaybackInput {
  return {
    plan: null,
    language: "en",
    muted: false,
    wordAudioUrl: null,
    ayahAudioUrl: "https://example.test/ayah-1-2.mp3",
    translate: (key) => key,
    holdForPlayback: () => { events.push("hold"); },
    releasePlayback: () => { events.push("release"); },
    listen: (scope) => { events.push(`listen:${scope}`); },
    enabled: true,
    ...overrides,
  };
}

function renderOrchestrator(plan: HandsFreePlan, overrides: Partial<TutorPlaybackInput> = {}) {
  function Probe() {
    useTutorPlaybackOrchestrator(baseInput({ plan, ...overrides }));
    return null;
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  return act(async () => {
    root?.render(<Probe />);
  });
}

/** Fire the playback backstop, then the re-open beat, flushing in between. */
async function runPastBackstop() {
  await act(async () => {
    vi.advanceTimersByTime(HANDS_FREE_TIMING.playbackTimeoutMs);
  });
  await act(async () => {
    vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  events.length = 0;
  playBehavior = "start";
  NeverEndingAudio.instances.length = 0;
  (globalThis as { Audio?: unknown }).Audio = NeverEndingAudio;
  (globalThis as { speechSynthesis?: unknown }).speechSynthesis = silentSynthesis;
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
  // The hook under test now enables the neural coaching voice, so every coach
  // step attempts a real `fetch()` to /api/coach-speech. In happy-dom that URL
  // resolves against http://localhost:3000 and attempts a real TCP connect —
  // real I/O that `vi.useFakeTimers()` cannot control, racing the
  // backstop/silent-voice timers and making cancel counts non-deterministic
  // (2 cancels normally, 1 or 3 when the refusal lands late). These tests pin
  // the orchestrator's cancel/backstop behaviour, not the neural provider, so
  // fail the endpoint fast and deterministically: a rejected promise settles
  // in microtask time, always before any timer, which is exactly the
  // "neural unreachable, fall back to the browser voice" path.
  realFetch = globalThis.fetch;
  const coachSpeechStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/api/coach-speech")) {
      throw new Error("neural coach voice disabled in tests");
    }
    return realFetch!(input as RequestInfo, init);
  }) as typeof fetch;
  globalThis.fetch = coachSpeechStub;
});

afterEach(() => {
  if (realFetch) globalThis.fetch = realFetch;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  if (container) {
    container.remove();
    container = null;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ tests */

describe("a trusted recording that outlasts the playback backstop", () => {
  it("holds the lesson until the recording finishes — the mic never opens over it", async () => {
    const plan: HandsFreePlan = {
      key: "s1#7",
      steps: [{ kind: "qari-ayah" }],
      resume: "ayah",
      terminal: false,
    };
    await renderOrchestrator(plan);
    // Past the old 8s cap and the re-open beat: a real ayah can be a minute
    // long, and the lesson must wait for it rather than resolve the step while
    // the reciter is still audible.
    await runPastBackstop();

    const audio = NeverEndingAudio.instances[0];
    expect(audio, "a recording should have been played").toBeDefined();
    expect(audio.paused).toBe(false);
    expect(events.filter((event) => event.startsWith("listen:"))).toEqual([]);

    // The recording ends; only then does the microphone re-open.
    await act(async () => { audio.finish(); });
    await act(async () => {
      vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50);
    });
    expect(events).toContain("listen:ayah");
  });

  it("gives up on a recording that never starts, and stops it so a late load cannot sound under the open mic", async () => {
    playBehavior = "hang";
    const plan: HandsFreePlan = {
      key: "s1#9",
      steps: [{ kind: "qari-ayah" }],
      resume: "ayah",
      terminal: false,
    };
    await renderOrchestrator(plan);
    await runPastBackstop();

    const audio = NeverEndingAudio.instances[0];
    expect(audio, "a recording should have been attempted").toBeDefined();
    // The step was given up on — but the element was never stopped, so a
    // play() the browser was still deciding could start sounding after the
    // microphone re-opened.
    expect(events).toContain("audio-pause");
    expect(events).toContain("audio-src-removed");
    expect(events).toContain("listen:ayah");
    expect(events.indexOf("audio-pause")).toBeLessThan(events.indexOf("listen:ayah"));
  });
});

describe("a coaching voice that swallows the utterance silently", () => {
  it("resolves the coach step promptly instead of holding the mic closed for the full backstop", async () => {
    // iOS Safari: speak() accepts the utterance, nothing is audible,
    // speaking stays false, onend/onerror never fire.
    (globalThis as { speechSynthesis?: unknown }).speechSynthesis = {
      ...silentSynthesis,
      speaking: false,
      pending: false,
    };
    const instrumented: Array<{ kind: string; details: Record<string, unknown> }> = [];
    const plan: HandsFreePlan = {
      key: "s1#silent",
      steps: [{ kind: "coach", messageKey: "handsfree.nowYouSayIt", speak: true }],
      resume: "word",
      terminal: false,
    };
    await renderOrchestrator(plan, {
      onInstrument: (kind, details) => {
        instrumented.push({ kind, details });
      },
    });

    // Past the silent-voice check and the re-open beat, but far short of the
    // 8s backstop: the step must already have resolved and the mic re-opened,
    // or the learner recites into a closed mic and the turn is clipped.
    await act(async () => {
      vi.advanceTimersByTime(SILENT_TTS_CHECK_MS + 100);
    });
    await act(async () => {
      vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50);
    });

    expect(events).toContain("listen:word");
    // The backstop never fired: only the silent-step cancel ran.
    expect(events.filter((event) => event === "synth-cancel")).toHaveLength(1);

    const tts = instrumented.find((event) => event.kind === "tts.step");
    expect(tts?.details).toMatchObject({
      key: "handsfree.nowYouSayIt",
      spoken: true,
      resolvedBy: "silent-immediate",
    });
    expect(tts?.details.audibleMs).toBeLessThan(HANDS_FREE_TIMING.playbackTimeoutMs);

    const reopened = instrumented.find((event) => event.kind === "mic.reopened");
    expect(reopened?.details).toMatchObject({ scope: "word" });
    expect(reopened?.details.msSincePlaybackEnd).toBeLessThan(HANDS_FREE_TIMING.playbackTimeoutMs);
  });

  it("leaves the backstop in place when the platform does not report liveness", async () => {
    // speaking is unknown (no field): the step must NOT resolve early, or a
    // voice that was merely slow to start would be cut off.
    (globalThis as { speechSynthesis?: unknown }).speechSynthesis = silentSynthesis;
    const instrumented: Array<{ kind: string; details: Record<string, unknown> }> = [];
    const plan: HandsFreePlan = {
      key: "s1#unknown",
      steps: [{ kind: "coach", messageKey: "handsfree.nowYouSayIt", speak: true }],
      resume: "word",
      terminal: false,
    };
    await renderOrchestrator(plan, {
      onInstrument: (kind, details) => {
        instrumented.push({ kind, details });
      },
    });

    await act(async () => {
      vi.advanceTimersByTime(SILENT_TTS_CHECK_MS + 100);
    });
    expect(events.filter((event) => event.startsWith("listen:"))).toEqual([]);

    await runPastBackstop();
    expect(events).toContain("listen:word");
    const tts = instrumented.find((event) => event.kind === "tts.step");
    expect(tts?.details).toMatchObject({ spoken: true, resolvedBy: "backstop" });
  });
});

describe("a neural voice that is still fetching at the silence probe", () => {
  it("does not cancel the neural attempt or fall back to the browser voice", async () => {
    // Production defect: the 400ms speechSynthesis silence probe fired while
    // the neural voice was still fetching its audio, cancelling every neural
    // utterance mid-flight. English fell back to the robotic browser voice;
    // Pashto — with no browser voice — went silent.
    (globalThis as { speechSynthesis?: unknown }).speechSynthesis = {
      ...silentSynthesis,
      speaking: false,
      pending: false,
    };
    // A slow neural endpoint: the fetch stays pending past the silence
    // probe, the way a real synthesis round-trip always does.
    let resolveFetch!: (response: unknown) => void;
    const fetchGate = new Promise((resolve) => { resolveFetch = resolve; });
    const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/coach-speech")) return fetchGate;
      return realFetch!(input as RequestInfo, init);
    }) as typeof fetch;
    globalThis.fetch = fetchStub;
    const origCreateObjectURL = globalThis.URL.createObjectURL;
    const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
    (globalThis.URL as unknown as { createObjectURL: unknown }).createObjectURL = () => "blob:fake-neural";
    (globalThis.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = () => {};
    try {
      const instrumented: Array<{ kind: string; details: Record<string, unknown> }> = [];
      const plan: HandsFreePlan = {
        key: "s1#neural-slow",
        steps: [{ kind: "coach", messageKey: "handsfree.nowYouSayIt", speak: true }],
        resume: "word",
        terminal: false,
      };
      await renderOrchestrator(plan, {
        onInstrument: (kind, details) => { instrumented.push({ kind, details }); },
      });
      // Let the speak() call reach the fetch.
      await act(async () => {});
      // Past the silence probe: the neural attempt must still be in flight —
      // no browser fallback speech, no early step resolution.
      await act(async () => {
        vi.advanceTimersByTime(SILENT_TTS_CHECK_MS + 100);
      });
      expect(events).not.toContain("synth-speak");
      expect(events.filter((event) => event.startsWith("listen:"))).toEqual([]);

      // The audio arrives late and plays; finishing it resolves the step.
      await act(async () => {
        resolveFetch({
          ok: true,
          blob: () => Promise.resolve(new Blob(["fake-audio"], { type: "audio/mpeg" })),
        });
      });
      const neuralAudio = NeverEndingAudio.instances[NeverEndingAudio.instances.length - 1];
      expect(neuralAudio, "the neural audio should have been created").toBeDefined();
      expect(events).toContain("audio-play");
      expect(events).not.toContain("synth-speak");

      await act(async () => { neuralAudio.finish(); });
      await act(async () => {
        vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50);
      });
      const tts = instrumented.find((event) => event.kind === "tts.step");
      expect(tts?.details).toMatchObject({
        key: "handsfree.nowYouSayIt",
        spoken: true,
        resolvedBy: "onend",
      });
      expect(events).toContain("listen:word");
    } finally {
      (globalThis.URL as unknown as { createObjectURL: unknown }).createObjectURL = origCreateObjectURL;
      (globalThis.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = origRevokeObjectURL;
    }
  });
});

describe("a coaching voice that never reports finishing", () => {
  it("cancels the utterance before the microphone re-opens", async () => {
    const plan: HandsFreePlan = {
      key: "s1#8",
      steps: [{ kind: "coach", messageKey: "handsfree.nowYouSayIt", speak: true }],
      resume: "word",
      terminal: false,
    };
    await renderOrchestrator(plan);
    await runPastBackstop();

    // speakCoaching cancels once before speaking; the backstop must cancel
    // again so a still-talking voice cannot speak under the open microphone.
    const cancels = events.filter((event) => event === "synth-cancel").length;
    expect(cancels).toBe(2);
    expect(events).toContain("listen:word");
    const lastCancel = events.lastIndexOf("synth-cancel");
    expect(lastCancel).toBeLessThan(events.indexOf("listen:word"));
  });
});

describe("a newer turn while the teacher is still speaking", () => {
  it("silences the superseded sentence before a silent turn re-opens the microphone", async () => {
    let current: HandsFreePlan = {
      key: "s1#3",
      steps: [{ kind: "coach", messageKey: "tutor.uncertain", speak: true }],
      resume: "ayah",
      terminal: false,
    };
    let state: { line: string | null } = { line: null };
    function Probe() {
      state = useTutorPlaybackOrchestrator(baseInput({ plan: current }));
      return null;
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root?.render(<Probe />); });
    // The sentence is being spoken (it never reports finishing on its own).
    await act(async () => { vi.advanceTimersByTime(SILENT_TTS_CHECK_MS - 100); });
    expect(events).toContain("synth-speak");
    const cancelsWhileSpeaking = events.filter((event) => event === "synth-cancel").length;

    // A newer turn arrives that says nothing and just listens.
    current = { key: "s1#4", steps: [], resume: "ayah", terminal: false };
    await act(async () => { root?.render(<Probe />); });
    await act(async () => { vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50); });

    const cancels = events
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => event === "synth-cancel");
    expect(cancels.length).toBe(cancelsWhileSpeaking + 1);
    expect(events).toContain("listen:ayah");
    expect(cancels[cancels.length - 1].index).toBeLessThan(events.indexOf("listen:ayah"));
    // The cancelled sentence is not put back on screen over the newer turn.
    expect(state.line).toBeNull();
  });

  it("does not cancel anyone else's voice when the lesson was not speaking", async () => {
    let current: HandsFreePlan = { key: "s1#1", steps: [], resume: "ayah", terminal: false };
    function Probe() {
      useTutorPlaybackOrchestrator(baseInput({ plan: current }));
      return null;
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root?.render(<Probe />); });
    await act(async () => { vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50); });
    current = { key: "s1#2", steps: [], resume: "ayah", terminal: false };
    await act(async () => { root?.render(<Probe />); });
    await act(async () => { vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50); });
    expect(events).not.toContain("synth-cancel");
  });
});

describe("a neural fetch that resolves after its plan is gone", () => {
  /**
   * The defect: `cancel()` during the neural fetch found nothing to stop — no
   * audio existed yet — so when the response landed after a newer plan had
   * already re-opened the microphone, the stale sentence started playing into
   * it (or the composite fell through and the browser voice read it). The
   * fetch below deliberately ignores its abort signal and resolves anyway,
   * the worst case: the response must still be discarded before playback.
   */
  type Ending = "superseded" | "disabled" | "unmounted";

  async function lateFetchAfter(ending: Ending) {
    (globalThis as { speechSynthesis?: unknown }).speechSynthesis = { ...silentSynthesis, speaking: true };
    let resolveFetch!: (response: unknown) => void;
    const fetchGate = new Promise((resolve) => { resolveFetch = resolve; });
    let fetchSignal: AbortSignal | undefined;
    let fetchCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/coach-speech")) {
        fetchCalls += 1;
        fetchSignal = init?.signal ?? undefined;
        return fetchGate;
      }
      return realFetch!(input as RequestInfo, init);
    }) as typeof fetch;
    const origCreate = globalThis.URL.createObjectURL;
    const origRevoke = globalThis.URL.revokeObjectURL;
    let objectUrls = 0;
    (globalThis.URL as unknown as { createObjectURL: unknown }).createObjectURL = () => { objectUrls += 1; return "blob:stale"; };
    (globalThis.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = () => {};
    try {
      let current: HandsFreePlan = {
        key: "s1#stale-neural",
        steps: [{ kind: "coach", messageKey: "tutor.uncertain", speak: true }],
        resume: "ayah",
        terminal: false,
      };
      let enabled = true;
      let mounted = true;
      let state: { performing: boolean; line: string | null } = { performing: false, line: null };
      const Probe = () => {
        state = useTutorPlaybackOrchestrator(baseInput({ plan: current, enabled }));
        return null;
      };
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root?.render(<Probe />); });
      await act(async () => {});
      expect(fetchCalls, "the neural fetch should be in flight").toBe(1);

      if (ending === "superseded") {
        current = { key: "s1#next", steps: [], resume: "ayah", terminal: false };
        await act(async () => { root?.render(<Probe />); });
        await act(async () => { vi.advanceTimersByTime(HANDS_FREE_TIMING.resumeDelayMs + 50); });
      } else if (ending === "disabled") {
        enabled = false;
        await act(async () => { root?.render(<Probe />); });
      } else {
        mounted = false;
        await act(async () => { root?.unmount(); });
        root = null;
      }
      expect(fetchSignal?.aborted, "the stale fetch is aborted").toBe(true);
      const eventsBeforeLateResponse = events.length;
      const listensBefore = events.filter((event) => event.startsWith("listen:"));

      // The response lands anyway, after the plan is gone.
      await act(async () => {
        resolveFetch({
          ok: true,
          status: 200,
          blob: () => Promise.resolve(new Blob(["stale-audio"], { type: "audio/mpeg" })),
        });
      });
      await act(async () => { vi.advanceTimersByTime(HANDS_FREE_TIMING.playbackTimeoutMs + HANDS_FREE_TIMING.resumeDelayMs + 100); });

      const after = events.slice(eventsBeforeLateResponse);
      // No audio starts: no neural element, no browser fallback voice.
      expect(after).not.toContain("audio-play");
      expect(after).not.toContain("synth-speak");
      expect(objectUrls).toBe(0);
      // The microphone is left as it was: nothing re-holds it, nothing
      // re-opens it a second time.
      expect(after.filter((event) => event === "hold" || event === "release")).toEqual([]);
      expect(events.filter((event) => event.startsWith("listen:"))).toEqual(listensBefore);
      if (mounted) {
        expect(state.performing).toBe(false);
        expect(state.line).toBeNull();
      }
      return { listensBefore };
    } finally {
      (globalThis.URL as unknown as { createObjectURL: unknown }).createObjectURL = origCreate;
      (globalThis.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = origRevoke;
    }
  }

  it("superseded: the newer plan's microphone stays open and no stale audio starts", async () => {
    const { listensBefore } = await lateFetchAfter("superseded");
    expect(listensBefore).toEqual(["listen:ayah"]);
  });

  it("disabled: no stale audio starts and the microphone is not re-opened", async () => {
    const { listensBefore } = await lateFetchAfter("disabled");
    expect(listensBefore).toEqual([]);
  });

  it("unmounted: no stale audio starts", async () => {
    await lateFetchAfter("unmounted");
  });
});

describe("a superseded run never starts its trusted recording", () => {
  it("checks the run before playback starts, not only after", async () => {
    let current: HandsFreePlan = {
      key: "s1#coach-then-qari",
      steps: [
        { kind: "coach", messageKey: "tutor.uncertain", speak: false },
        { kind: "qari-ayah" },
      ],
      resume: "ayah",
      terminal: false,
    };
    function Probe() {
      useTutorPlaybackOrchestrator(baseInput({ plan: current }));
      return null;
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root?.render(<Probe />); });
    // Superseded while the sentence is on screen, before the recording step.
    current = { key: "s1#next", steps: [], resume: "ayah", terminal: false };
    await act(async () => { root?.render(<Probe />); });
    await act(async () => { vi.advanceTimersByTime(HANDS_FREE_TIMING.coachDisplayMs + HANDS_FREE_TIMING.resumeDelayMs + 100); });
    expect(events).not.toContain("audio-play");
    expect(events.filter((event) => event.startsWith("listen:"))).toEqual(["listen:ayah"]);
  });
});
