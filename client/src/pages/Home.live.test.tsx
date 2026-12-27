/**
 * @vitest-environment happy-dom
 *
 * The microphone, the live server, and the interruption — end to end.
 *
 * This is the locked requirement under test: a learner must not have to finish
 * the ayah and stop before the app notices a skipped word. So nothing here is
 * a mock that emits an interruption on cue. The page is the real Study screen,
 * the routes are the **real** `recitation.startLive` and
 * `recitation.ingestLiveAudio` from `server/recitationRouter.ts`, called through their
 * real `.strict()` schemas, and the decision to interrupt is made by Codex's
 * tracker applying its own stability rule to transcripts it aligns itself.
 *
 * The only thing stubbed is the network beyond the router: Quran.com's ayah
 * text and the transcription provider. Those are what the server would call,
 * and neither is what these tests are about. Everything between the learner's
 * microphone and the teacher's interruption is production code.
 *
 * What that buys: a test cannot pass by agreeing with an out-of-date idea of
 * the contract, and it cannot pass by the browser deciding a word was missed.
 * The browser sends audio and identifiers; the omission is the server's.
 *
 * It is still not a microphone test. There is no real audio and no real voice
 * anywhere in it — the analyser is fake and the transcripts are chosen by the
 * test. Whether the thresholds and the chunk cadence suit a real learner in a
 * real room is a question for a physical device.
 */
import React, { act } from "react";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "../../../server/_core/context";
import { resetContinuousTutorStreamsForTests } from "../../../server/continuousTutor";
import { resetRecitationRateLimitForTests } from "../../../server/recitationRateLimit";
import { getTrustedTutorSession, resetLiveTutorSessionsForTests } from "../../../server/tutorRouter";
import { SUPPORTED_LANGUAGE_CODES } from "@shared/languages";
import { loadLocale } from "@locales/index";
import en from "@locales/en";
import { normalizeForSpeech } from "@/lib/coachSpeechProvider";
import { VOICE_ACTIVITY_DEFAULTS } from "@/lib/voiceActivity";
import { LIVE_CHUNK_INTERVAL_MS } from "@shared/liveRecitation";
import { LIVE_PAUSE, LIVE_RETRY } from "@/hooks/useLiveRecitationStream";

/* ---------------------------------------------------------- the Quran text */

const AYAH_NUMBER = 2;
const AYAH_ARABIC = "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ";
const TARGET = "رَبِّ";
/** Three ayahs, so completing Ayah 2 has somewhere to go — and so the server's
 *  own count of the surah agrees with the page's. */
const SURAH_TEXT = [
  "بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ",
  AYAH_ARABIC,
  "ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ",
];
const WORD_AUDIO_URL = "https://audio.qurancdn.example/wbw/001_002_003.mp3";

/* -------------------------------------------- the real router, through tRPC */

const routerCalls: { name: string; input: Record<string, unknown> }[] = [];
/** Every answer `ingestLiveAudio` actually returned to the browser. */
const liveAnswers: LiveAnswer[] = [];

type LiveAnswer = {
  acknowledgement: { status: string; sequence: number; appliedSequence: number; chunkId: string };
  event: { targetWordIndex: number; targetArabic: string } | null;
  nextChannel: string;
  tutor: { status: string } | null;
};

/**
 * How the fake transport misbehaves.
 *
 * `unreachable` throws before the router is invoked, so nothing is committed.
 * `lost-response` runs the real route, discards what it returned, and throws —
 * the server has committed and the browser does not know it.
 */
type LiveControl = {
  /** Fail only this procedure, this many times, before it reaches the server. */
  failNext?: { name: string; remaining: number; /** Never answer, instead of failing. */ hangs?: boolean };
  /** Answer every tutor and live request with this error. */
  refuse?: { code: string; retryAfterSeconds?: number };
  turnDelayMs?: number;
  /** Hold the answer to a finished recording this long. */
  reviewDelayMs?: number;
  /** The server no longer has the lesson the next finished recording names. */
  reviewLost?: boolean;
  fault?: { mode: "unreachable" | "lost-response"; remaining: number };
};
const callerRef: { current: ReturnType<typeof import("../../../server/routers")["appRouter"]["createCaller"]> | null } = { current: null };

vi.mock("@/lib/trpc", () => {
  const words = "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ".split(" ");
  const ayahs = [
    { number: 1, verseKey: "1:1", arabic: "بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ", translation: "In the name of Allah", transliteration: null, audioUrl: "https://audio.example/001001.mp3", wordAudio: [] },
    {
      number: 2, verseKey: "1:2", arabic: "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ",
      translation: "All praise is for Allah, Lord of all worlds", transliteration: null,
      audioUrl: "https://audio.example/001002.mp3",
      wordAudio: words.map((arabic, index) => ({ position: index + 1, arabic, url: `https://audio.qurancdn.example/wbw/001_002_00${index + 1}.mp3` })),
    },
    { number: 3, verseKey: "1:3", arabic: "ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ", translation: "the Most Compassionate, Most Merciful", transliteration: null, audioUrl: "https://audio.example/001003.mp3", wordAudio: [] },
  ];
  const surah = { number: 1, nameSimple: "Al-Fatiha", nameArabic: "الفاتحة", versesCount: 3, revelationPlace: "makkah", translatedName: "The Opening" };
  const FAKE_SURAH = { surah, reciterId: 7, translationId: 131, ayahs, wordAudioSource: { provider: "quran.com", kind: "word-file", reciterName: null, matchesSelectedReciter: false } };
  const FAKE_INDEX = {
    surahs: [surah], juzs: [{ number: 30, firstSurah: 78, firstAyah: 1 }],
    reciters: [{ id: 7, name: "Test Reciter", style: null, available: true }],
    translations: [{ id: 131, authorName: "Test Translation", languageName: "english" }],
  };
  const empty = () => ({ data: undefined, isSuccess: false, isLoading: false, isError: false, error: null, refetch: () => {} });
  const ready = (data: unknown) => () => ({ data, isSuccess: true, isLoading: false, isError: false, error: null, refetch: () => {} });
  const noop = () => ({ mutateAsync: async () => undefined, mutate: () => {}, isPending: false, reset: () => {} });

  /**
   * Every tutor and recitation call goes to the real router.
   *
   * Not a stand-in for it: the same procedures the deployed server exposes,
   * with the same input schemas and the same process-local stores, so a payload
   * these tests send is accepted or rejected for exactly the reason production
   * would accept or reject it.
   */
  const live = (name: string) => () => ({
    isPending: false,
    reset: () => {},
    mutate: () => {},
    mutateAsync: async (input: Record<string, unknown>) => {
      routerCalls.push({ name, input });
      const caller = callerRef.current;
      if (!caller) throw new Error("no router caller");
      const [group, procedure] = name.split(".") as ["tutor" | "recitation", string];
      const control = (globalThis as { __live?: LiveControl }).__live;

      // A slow `tutor.turn`, so the Start ordering barrier is observable. Over a
      // real network this is ordinary; in process it has to be asked for.
      if (name === "tutor.turn" && control?.turnDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, control.turnDelayMs));
      }

      if (name === "recitation.evaluateWithTutor" && control?.reviewDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, control.reviewDelayMs));
      }
      if (name === "recitation.evaluateWithTutor" && control?.reviewLost) {
        control.reviewLost = false;
        input = { ...input, session: { ...(input.session as object), sessionId: crypto.randomUUID() } };
      }

      // The transport fault, injected around the real route.
      if (name === "recitation.ingestLiveAudio" && control?.fault && control.fault.remaining > 0) {
        control.fault.remaining -= 1;
        if (control.fault.mode === "unreachable") {
          // The request never reached the server. Nothing was committed.
          throw new Error("network unreachable");
        }
        // The server did the work; the response was lost on the way home. This
        // is the failure #63's replay exists for, and the browser cannot tell
        // it apart from the case above.
        await (caller[group] as Record<string, (value: unknown) => Promise<unknown>>)[procedure](input);
        throw new Error("response lost");
      }

      if (control?.failNext && control.failNext.name === name && control.failNext.remaining > 0) {
        control.failNext.remaining -= 1;
        if (control.failNext.hangs) return new Promise(() => {});
        throw new Error("network unreachable");
      }

      // The lesson store is not answering: what every one of these routes
      // returns then, in the shape a browser receives it.
      if (control?.refuse) throw Object.assign(new Error("refused"), { data: control.refuse });

      const out = await (caller[group] as Record<string, (value: unknown) => Promise<unknown>>)[procedure](input);
      if (name === "tutor.start") {
        const answer = out as { session?: { sessionId: string } };
        if (answer.session) (globalThis as { __sessionId?: string }).__sessionId = answer.session.sessionId;
      }
      if (name === "recitation.startLive") {
        const answer = out as { stream?: { streamId: string } | null };
        if (answer.stream) (globalThis as { __streamId?: string | null }).__streamId = answer.stream.streamId;
      }
      if (name === "recitation.ingestLiveAudio") {
        (globalThis as { __answers?: unknown[] }).__answers?.push(out);
      }
      return out;
    },
  });

  return {
    trpc: {
      // The header's sign-in entry point reads the query cache through this
      // and signs out through auth.logout; neither is exercised here, but
      // the page must still mount with them stubbed.
      useUtils: () => ({ auth: { me: { setData: () => {}, invalidate: async () => undefined } } }),
      quran: { index: { useQuery: ready(FAKE_INDEX) }, surah: { useQuery: ready(FAKE_SURAH) } },
      auth: { me: { useQuery: empty }, logout: { useMutation: noop } },
      recitation: {
        evaluate: { useMutation: noop },
        evaluateWithTutor: { useMutation: live("recitation.evaluateWithTutor") },
        ingestChunk: { useMutation: noop },
        startLive: { useMutation: live("recitation.startLive") },
        ingestLiveAudio: { useMutation: live("recitation.ingestLiveAudio") },
      },
      tutor: {
        start: { useMutation: live("tutor.start") },
        turn: { useMutation: live("tutor.turn") },
      },
      learner: {
        syncProgress: { useMutation: noop },
        syncQaidaProgress: { useMutation: noop },
        recordMemorizationAttempt: { useMutation: noop },
        getReviewQueue: { useQuery: empty },
      },
    },
  };
});

import Home from "./Home";
import { LocaleProvider } from "@/contexts/LocaleContext";

/* --------------------------------------------------- the network beyond it */

const originalFetch = global.fetch;
/** Transcripts the stubbed provider will return, in order. */
let transcripts: string[] = [];
const transcribed: string[] = [];

function stubNetwork() {
  global.fetch = vi.fn(async (target: RequestInfo | URL) => {
    const url = typeof target === "string" ? target : target.toString();
    if (url.includes("api.quran.com/api/v4/verses/by_chapter/1?")) {
      return new Response(JSON.stringify({
        verses: SURAH_TEXT.map((arabic, index) => ({
          verse_number: index + 1, verse_key: `1:${index + 1}`, text_uthmani: arabic, translations: [],
        })),
        pagination: { next_page: null },
      }), { status: 200 });
    }
    if (url.includes("/audio/transcriptions")) {
      const text = transcripts.shift() ?? "";
      transcribed.push(text);
      return new Response(JSON.stringify({ task: "transcribe", language: "ar", duration: 1, text, segments: [] }), { status: 200 });
    }
    if (url.includes("/chat/completions")) {
      return new Response(JSON.stringify({
        id: "chatcmpl-live", created: 0, model: "gpt-5-mini",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ encouragement: "", nextStep: "", spokenGuidance: "" }) }, finish_reason: "stop" }],
      }), { status: 200 });
    }
    throw new Error(`Unexpected request to ${url}`);
  }) as unknown as typeof fetch;
}

function context(): TrpcContext {
  return {
    req: { headers: {}, socket: { remoteAddress: "203.0.113.90" } },
    res: {},
    user: {
      id: 90, openId: "live-user", name: null, email: null, loginMethod: null, role: "user",
      createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    },
  } as TrpcContext;
}

/* ---------------------------------------------------------- the audio rig */

const played: string[] = [];
/** Every sentence handed to the speech synthesiser. */
const spokenText: string[] = [];
type FakeTrack = { stopped: boolean; muted: boolean; silent: boolean; readyState: "live" | "ended"; stop: () => void };
const tracks: FakeTrack[] = [];
/**
 * What the phone does to the microphone when its own voice speaks.
 *
 * `mutes-track`: iOS mutes the live track and does not give it back; only a new
 * request for the microphone does. `interrupts-context`: the audio graph stops
 * running until it is resumed. `kills-context`: it never runs again.
 * `cuts-signal`: everything reports itself healthy and nothing arrives.
 */
let phoneVoice: "harmless" | "mutes-track" | "interrupts-context" | "kills-context" | "cuts-signal" = "harmless";
const contexts: FakeAudioContext[] = [];
/** The browser will not hand the microphone over. */
let microphoneRefused = false;
function phoneSpoke() {
  if (phoneVoice === "mutes-track") for (const track of tracks) track.muted = true;
  if (phoneVoice === "cuts-signal") for (const track of tracks) track.silent = true;
  if (phoneVoice === "interrupts-context" || phoneVoice === "kills-context") {
    for (const context of contexts) {
      if (context.state === "running") context.state = "interrupted";
      if (phoneVoice === "kills-context") context.dead = true;
    }
  }
}
let inputLevel = 0;
let clock = 0;
/** Interval timers, with their own periods, driven by `pump`. */
const timers = new Map<number, { fn: () => void; period: number; due: number }>();
let nextTimerId = 1;

class FakeAnalyser {
  fftSize = 1024;
  smoothingTimeConstant = 0.6;
  constructor(private context: FakeAudioContext) {}
  /** A muted track, or a graph that is not running, carries only silence. */
  private hears() {
    const { state, track } = this.context;
    return state === "running" && (track === null || (!track.muted && !track.silent && !track.stopped));
  }
  getFloatTimeDomainData(buffer: Float32Array) { buffer.fill(this.hears() ? inputLevel : 0); }
  getByteTimeDomainData(buffer: Uint8Array) {
    const amplitude = this.hears() ? Math.round(inputLevel * 128) : 0;
    for (let index = 0; index < buffer.length; index += 1) {
      buffer[index] = 128 + (index % 2 === 0 ? amplitude : -amplitude);
    }
  }
  disconnect() {}
}
class FakeAudioContext {
  state = "running";
  dead = false;
  track: FakeTrack | null = null;
  constructor() { contexts.push(this); }
  createMediaStreamSource(stream: { getTracks: () => FakeTrack[] }) {
    this.track = stream.getTracks()[0] ?? null;
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() { return new FakeAnalyser(this); }
  resume() { if (!this.dead && this.state !== "closed") this.state = "running"; return Promise.resolve(); }
  close() { this.state = "closed"; return Promise.resolve(); }
}
class FakeAudio {
  src = ""; currentTime = 0; playbackRate = 1; volume = 1;
  error: { code: number } | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play() { played.push(this.src); setTimeout(() => this.onended?.(), 0); return Promise.resolve(); }
  pause() {} load() {} removeAttribute() {}
}

/** Enough bytes per slice that the route's base64 minimum is comfortably met. */
let sliceCounter = 0;
function slice(): Blob {
  sliceCounter += 1;
  // Distinct content per slice, so a cumulative chunk genuinely grows. Identical
  // audio would be caught by the server's own digest as a retry — correctly, and
  // it would make this fixture test nothing.
  return new Blob([`slice-${sliceCounter}-${"x".repeat(64)}`], { type: "audio/webm" });
}

/**
 * A recorder that emits a timeslice on the fake clock, as a real one does.
 *
 * `start(250)` registers itself with the same timer table `pump` drives, so
 * rolling audio accumulates at the rate the hook asked for rather than all
 * arriving at once.
 */
class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported(type: string) { return type === "audio/webm"; }
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private timerId: number | null = null;
  constructor() { FakeRecorder.instances.push(this); }
  start(timeslice?: number) {
    this.state = "recording";
    this.ondataavailable?.({ data: slice() });
    const period = Math.max(1, timeslice ?? 250);
    this.timerId = nextTimerId;
    nextTimerId += 1;
    timers.set(this.timerId, {
      fn: () => { if (this.state === "recording") this.ondataavailable?.({ data: slice() }); },
      period, due: clock + period,
    });
  }
  stop() {
    this.state = "inactive";
    if (this.timerId !== null) { timers.delete(this.timerId); this.timerId = null; }
    // The browser order: one last blob with the tail, then the stop event.
    this.ondataavailable?.({ data: slice() });
    this.onstop?.();
  }
}

/** This learner is signed in, so the server paces them at this. */
const CHUNK_MS = LIVE_CHUNK_INTERVAL_MS.signedIn;
const VOICE = 0.25;
const QUIET = 0.001;

/**
 * Advance the fake clock and fire whichever interval timers are due.
 *
 * Each timer keeps its own period, so the analyser's 50ms frames and the
 * rolling-audio cut at `interimChunkMs` fire at their real relative rates
 * rather than together.
 */
async function pump(ms: number, level: number) {
  inputLevel = level;
  const frame = VOICE_ACTIVITY_DEFAULTS.frameMs;
  // Frames are cheap; letting the event loop run is not, and a chunk's round
  // trip through the real router is the expensive part. So frames advance in
  // small batches and the loop is given a turn between batches, which is what
  // lets a chunk request actually reach the server before the next one is cut.
  const batch = 4;
  let sinceFlush = 0;
  for (let elapsed = 0; elapsed < ms; elapsed += frame) {
    clock += frame;
    sinceFlush += 1;
    const flush = sinceFlush >= batch;
    if (flush) sinceFlush = 0;
    await act(async () => {
      for (const timer of Array.from(timers.values())) {
        if (clock < timer.due) continue;
        timer.due = clock + timer.period;
        timer.fn();
      }
      if (flush) await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function until(predicate: () => boolean, budgetMs = 2_500): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < budgetMs) {
    if (predicate()) return true;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  return predicate();
}

/* --------------------------------------------------------------- harness */

let container: HTMLDivElement;
let root: Root;
let realSetInterval: typeof setInterval;
let realClearInterval: typeof clearInterval;
let realPerformanceNow: () => number;

beforeAll(async () => {
  for (const code of SUPPORTED_LANGUAGE_CODES) await loadLocale(code);
});

async function settle(turns = 6) {
  for (let turn = 0; turn < turns; turn += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
}

beforeEach(async () => {
  window.localStorage.clear();
  document.documentElement.dir = "ltr";
  routerCalls.length = 0;
  played.length = 0;
  spokenText.length = 0;
  tracks.length = 0;
  contexts.length = 0;
  phoneVoice = "harmless";
  microphoneRefused = false;
  transcribed.length = 0;
  transcripts = [];
  inputLevel = 0;
  clock = 0;
  timers.clear();
  nextTimerId = 1;
  sliceCounter = 0;
  openedStreamId = null;
  liveAnswers.length = 0;
  (globalThis as { __streamId?: string | null }).__streamId = null;
  (globalThis as { __sessionId?: string }).__sessionId = "";
  (globalThis as { __answers?: unknown[] }).__answers = liveAnswers;
  (globalThis as { __live?: LiveControl }).__live = {};
  FakeRecorder.instances.length = 0;

  resetContinuousTutorStreamsForTests();
  resetLiveTutorSessionsForTests();
  resetRecitationRateLimitForTests();
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  vi.stubEnv("QURAN_EVALUATOR_URL", "");
  vi.stubEnv("QURAN_EVALUATOR_API_KEY", "");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_URL", "");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", "");
  stubNetwork();
  const { appRouter } = await import("../../../server/routers");
  callerRef.current = appRouter.createCaller(context());

  realSetInterval = globalThis.setInterval;
  realClearInterval = globalThis.clearInterval;
  realPerformanceNow = performance.now.bind(performance);
  globalThis.setInterval = ((handler: () => void, period?: number) => {
    const id = nextTimerId;
    nextTimerId += 1;
    const every = Math.max(1, period ?? 0);
    timers.set(id, { fn: handler, period: every, due: clock + every });
    return id as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id: number) => { timers.delete(id); }) as typeof clearInterval;
  performance.now = () => realPerformanceNow() + clock;

  (globalThis as { Audio?: unknown }).Audio = FakeAudio;
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  (window as unknown as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  (globalThis as { speechSynthesis?: unknown }).speechSynthesis = {
    speak: (utterance: { text?: string; onend?: (() => void) | null }) => {
      spokenText.push(utterance?.text ?? "");
      phoneSpoke();
      utterance?.onend?.();
    },
    cancel: () => {}, getVoices: () => [{ lang: "en-US", name: "Test English" }],
  };
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = class {
    voice: unknown = null; lang = ""; rate = 1;
    onend: (() => void) | null = null; onerror: (() => void) | null = null;
    constructor(public text: string) {}
  };
  Object.defineProperty(window, "MediaRecorder", { value: FakeRecorder, configurable: true, writable: true });
  Object.defineProperty(navigator, "mediaDevices", {
    value: {
      getUserMedia: async () => {
        if (microphoneRefused) throw new Error("NotAllowedError");
        const track: FakeTrack = {
          stopped: false, muted: false, silent: false, readyState: "live",
          stop() { track.stopped = true; track.readyState = "ended"; },
        };
        tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
    },
    configurable: true, writable: true,
  });
  for (const method of ["play", "pause", "load"] as const) {
    Object.defineProperty(HTMLMediaElement.prototype, method, {
      configurable: true, writable: true,
      value: function value(this: HTMLMediaElement) {
        if (method === "play") { played.push(this.getAttribute("src") ?? ""); return Promise.resolve(); }
        return undefined;
      },
    });
  }
  window.HTMLElement.prototype.scrollIntoView = () => {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.setInterval = realSetInterval;
  globalThis.clearInterval = realClearInterval;
  performance.now = realPerformanceNow;
  global.fetch = originalFetch;
  vi.unstubAllEnvs();
  callerRef.current = null;
});

async function mount() {
  await act(async () => { root.render(<LocaleProvider><Home /></LocaleProvider>); });
  await settle();
}

const text = () => container.textContent ?? "";
const inState = (state: string) => () => (container.querySelector(".handsfree")?.className ?? "").includes(`is-${state}`);
const stateLine = () => container.querySelector(".handsfree-state")?.textContent ?? "";
const callsTo = (name: string) => routerCalls.filter((call) => call.name === name);
/**
 * The open chunks this test's own component sent.
 *
 * Filtered by stream id because a chunk from the previous test's component can
 * still be in flight when this one starts; the server answers it `lost-stream`,
 * which is correct, and it is not this test's traffic.
 */
const interimChunks = () => {
  const streamId = callsTo("recitation.startLive").length
    ? (routerCalls.find((call) => call.name === "recitation.ingestLiveAudio" && call.input.streamId)?.input.streamId as string | undefined)
    : undefined;
  const mine = callsTo("recitation.ingestLiveAudio").filter((call) => call.input.turnComplete === false);
  const current = currentStreamId();
  return current ? mine.filter((call) => call.input.streamId === current) : mine.filter((call) => call.input.streamId === streamId);
};
/** The stream id the server generated for this test, once one exists. */
let openedStreamId: string | null = null;
const currentStreamId = () => (globalThis as { __streamId?: string | null }).__streamId ?? openedStreamId;


/** The knobs on the fake transport for this test. */
const control = () => (globalThis as { __live?: LiveControl }).__live!;
/** Make the next `n` live requests fail in this way. */
function injectLiveFault(mode: "unreachable" | "lost-response", remaining: number) {
  control().fault = { mode, remaining };
}
/** Every chunk request, including the attempts that failed. */
const liveRequests = () => callsTo("recitation.ingestLiveAudio").map((call) => call.input);
/** How many times the transcription provider was asked to do work. */
const transcriptionCalls = () => transcribed.length;
/** Chunk requests that threw rather than returning an answer. */
const failedChunkAttempts = () => liveRequests().length - liveAnswers.length;
/** The revision the tutor session is on right now, from the server's store. */
async function openedSessionRevision(): Promise<number> {
  const lookup = await getTrustedTutorSession({ sessionId: openedSessionId(), revision: -1 });
  const session = lookup.status === "current" ? lookup.session : lookup.handoff.session;
  return session?.revision ?? -1;
}
/** The session the router opened last, recorded as `tutor.start` answered. */
function openedSessionId(): string {
  return (globalThis as { __sessionId?: string }).__sessionId ?? "";
}

async function click(node: HTMLElement | null | undefined) {
  await act(async () => { node!.click(); });
  await settle();
}

async function openLesson() {
  const tab = Array.from(container.querySelectorAll<HTMLButtonElement>(".mode-tab"))
    .find((node) => (node.textContent ?? "").includes(en.strings["mode.study"]!));
  await click(tab);
  await click(container.querySelectorAll<HTMLButtonElement>(".study-pagination .dot")[AYAH_NUMBER - 1]);
}

async function startLiveTutor() {
  await click(container.querySelector<HTMLButtonElement>(".handsfree-begin"));
  await until(() => inState("learner-listening")() || inState("learner-speaking")());
}

/** The learner recites for this long, then stops until the turn is answered. */
async function reciteAndStop(speechMs = 4_500) {
  await pump(speechMs, VOICE);
  await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
  await until(() => inState("learner-listening")() || inState("learner-speaking")() || inState("waiting")());
}

/* ------------------------------------------------- 1: the stream is real */

describe("the hands-free session opens a real live stream", () => {
  it("binds a server-generated stream to the trusted lesson", async () => {
    await mount();
    await openLesson();
    await startLiveTutor();

    const [opened] = callsTo("recitation.startLive");
    expect(opened).toBeTruthy();
    // Reference only. The browser names the lesson; the server owns it.
    expect(Object.keys(opened.input)).toEqual(["session"]);
    expect(Object.keys(opened.input.session as object).sort()).toEqual(["revision", "sessionId"]);
  });

  it("sends the stream id the server generated, never one of its own", async () => {
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 2, VOICE);
    await until(() => interimChunks().length > 0);

    const streamIds = Array.from(new Set(interimChunks().map((call) => String(call.input.streamId))));
    expect(streamIds).toHaveLength(1);
    expect(streamIds[0]).toMatch(/^[0-9a-f-]{36}$/);
  });
});

/* --------------------------------------- 2: rolling audio, before silence */

describe("rolling audio reaches the server while the learner is still reciting", () => {
  it("sends several ordered chunks before any silence", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله ال"];
    await mount();
    await openLesson();
    await startLiveTutor();

    // Several chunks' worth of recitation, and not a moment of silence.
    await pump(CHUNK_MS * 3 + 300, VOICE);
    await until(() => interimChunks().length >= 3);

    const chunks = interimChunks();
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    // Strictly increasing, exactly as the server's one-in-flight reservation
    // requires. Nothing was sent concurrently.
    const sequences = chunks.map((call) => call.input.sequence as number);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    expect(new Set(sequences).size).toBe(sequences.length);
    // Still the learner's turn: nothing has been finalised.
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(0);
    expect(inState("learner-speaking")()).toBe(true);
  });

  it("sends audio and identifiers, and nothing about the Quran", async () => {
    transcripts = ["الحمد", "الحمد لله"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 2, VOICE);
    await until(() => interimChunks().length > 0);

    const sent = interimChunks()[0].input;
    expect(Object.keys(sent).sort()).toEqual([
      "attemptScope", "audioBase64", "captureEndedAtMs", "captureStartedAtMs", "chunkId",
      "learningLevel", "mimeType", "sequence", "session", "stability", "streamId",
      "turnComplete", "turnId", "uiLanguage",
    ]);
    for (const forbidden of ["expectedArabic", "expectedWordIndex", "missedWord", "targetWordIndex", "shouldAdvance", "correctionTarget", "transcript", "surah", "ayah"]) {
      expect(sent, forbidden).not.toHaveProperty(forbidden);
    }
    expect(sent.attemptScope).toBe("ayah");
    expect(sent.stability).toBe("interim");
    expect(sent.turnComplete).toBe(false);
  });
});

/* ------------------------------- 3 & 4: one observation is not a correction */

describe("the server decides when an omission is real", () => {
  it("does not interrupt on the first sight of a skipped word", async () => {
    // Word 3 absent, word 4 present, seen once. The tracker can reach
    // `possible-skip` from this and nothing more.
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 3 + 200, VOICE);
    await until(() => interimChunks().length >= 3);

    // The learner is still reciting, undisturbed, and nothing on the screen
    // says anything about a word.
    expect(inState("learner-speaking")()).toBe(true);
    expect(container.querySelector(".tutor-target")).toBeNull();
    expect(text()).not.toContain(en.strings["tutor.wordMissed"]);
  });

  it("interrupts mid-ayah once the omission is stable", async () => {
    // The same absence twice running. That is the server's rule, applied by
    // the server: two consecutive ordered observations of the target missing
    // with a later word aligned after it.
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();

    await pump(CHUNK_MS * 4 + 400, VOICE);
    // No silence has happened. The learner is still going.
    await until(() => played.includes(WORD_AUDIO_URL));

    // Capture stopped on the server's word, not on a pause, and the teaching
    // sequence started: the trusted recording of رَبِّ played.
    expect(played).toContain(WORD_AUDIO_URL);
    expect(await until(() => text().includes(TARGET))).toBe(true);
    // The partial turn was never submitted: asking the evaluator about speech
    // the server has already ruled on could produce a second, different answer.
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(0);
  });

  it("re-opens the microphone for the one word, by itself", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 4 + 400, VOICE);

    expect(await until(() => inState("learner-listening")())).toBe(true);
    expect(text()).toContain(en.strings["handsfree.scopeWord"]);
    // No press was needed anywhere in that.
    expect(container.querySelectorAll(".tutor-control")).toHaveLength(0);
  });
});

/* ---------------------------- 5 & 6: what the interruption must not allow */

describe("an interrupted turn is over", () => {
  it("submits nothing when the detector reports silence afterwards", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 4 + 400, VOICE);
    await until(() => played.includes(WORD_AUDIO_URL));

    const before = callsTo("recitation.evaluateWithTutor").length;
    // The frames the detector still had queued behind the interruption,
    // arriving as "the learner has stopped".
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 600, QUIET);
    await settle(4);

    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(before);
  });

  it("stops streaming rolling audio while the correction is running", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 4 + 400, VOICE);
    await until(() => played.includes(WORD_AUDIO_URL));
    await until(() => inState("learner-listening")());

    const before = interimChunks().length;
    // The learner is answering with the one word. The live route refuses an
    // open chunk during a correction, so the browser does not send one.
    await pump(CHUNK_MS * 3, VOICE);
    expect(interimChunks()).toHaveLength(before);
  });
});

/* ------------------------------------- 10: a retry cannot correct twice */

describe("a repeated chunk cannot produce a second interruption", () => {
  it("keeps one correction however many times the same audio arrives", async () => {
    transcripts = [
      "الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين",
      "الحمد لله العالمين", "الحمد لله العالمين",
    ];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 4 + 400, VOICE);
    await until(() => played.includes(WORD_AUDIO_URL));

    const target = container.querySelectorAll(".tutor-target");
    expect(target).toHaveLength(1);

    // Whatever else arrives, the lesson holds one correction on one word.
    await pump(CHUNK_MS * 3, VOICE);
    await settle(4);
    expect(container.querySelectorAll(".tutor-target")).toHaveLength(1);
    expect(container.querySelector(".tutor-target p")?.textContent).toBe(TARGET);
  });
});

/* ------------------------------------------------- 11: failing closed */

describe("a lesson the server no longer has", () => {
  it("stops everything rather than inventing a correction", async () => {
    transcripts = ["الحمد", "الحمد لله"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 2, VOICE);
    await until(() => interimChunks().length > 0);
    const lostSession = (callsTo("recitation.startLive")[0]?.input.session ?? {}) as { sessionId?: string };
    const lostStreamId = callsTo("recitation.ingestLiveAudio")[0]?.input.streamId;
    expect(lostStreamId).toEqual(expect.any(String));
    const opensBeforeLoss = callsTo("recitation.startLive").length;

    // The process-local session and stream are gone — a serverless instance was
    // recycled mid-lesson.
    resetLiveTutorSessionsForTests();
    resetContinuousTutorStreamsForTests();

    // The next rolling chunk is answered `lost-stream`, and the browser stops
    // streaming rather than talking to a stream nobody holds.
    await pump(CHUNK_MS + 200, VOICE);
    const afterLoss = interimChunks().length;
    await pump(CHUNK_MS * 2, VOICE);
    expect(interimChunks()).toHaveLength(afterLoss);

    // The learner finishes their turn. The trusted route has no lesson to apply
    // it to, so nothing is applied and the tutor reports the loss.
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 200, QUIET);
    expect(await until(() => inState("session-lost")(), 3_000)).toBe(true);
    expect(stateLine()).toContain(en.strings["handsfree.stateReconnect"]);
    expect(container.querySelector(".handsfree-lost")).toBeTruthy();
    // Reached through the real lost-tutor answer to the finalised turn, and
    // fail-closed: no stream was re-opened for the lesson the server lost.
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(1);
    expect(callsTo("recitation.startLive")).toHaveLength(opensBeforeLoss);

    // The Quran did not move and nothing was marked complete.
    expect(container.querySelector(".study-index")?.textContent).toBe("02");
    expect(container.querySelector(".tutor-target")).toBeNull();

    // Restart uses the already-granted microphone stream but opens a fresh
    // server lesson at the same ayah. It must clear the terminal audio state;
    // otherwise the restart button appears to work while live streaming stays
    // disabled forever.
    const streamsBeforeRestart = callsTo("recitation.startLive").length;
    await click(container.querySelector<HTMLButtonElement>(".handsfree-restart"));
    expect(await until(() => inState("learner-listening")() || inState("learner-speaking")(), 3_000)).toBe(true);
    expect(inState("session-lost")()).toBe(false);
    expect(callsTo("recitation.startLive").length).toBeGreaterThan(streamsBeforeRestart);
    expect(container.querySelector(".study-index")?.textContent).toBe("02");
    // The fresh lesson is a different server session, and live streaming is
    // back on it: rolling chunks flow to the newly opened stream.
    const reopened = callsTo("recitation.startLive").at(-1)?.input.session as { sessionId?: string } | undefined;
    expect(reopened?.sessionId).toBeTruthy();
    expect(reopened?.sessionId).not.toBe(lostSession.sessionId);
    const chunksBefore = callsTo("recitation.ingestLiveAudio").length;
    await pump(CHUNK_MS * 2 + 200, VOICE);
    expect(await until(() => callsTo("recitation.ingestLiveAudio").length > chunksBefore)).toBe(true);
    const restartedStreamId = callsTo("recitation.ingestLiveAudio").at(-1)?.input.streamId;
    expect(restartedStreamId).toEqual(expect.any(String));
    expect(restartedStreamId).not.toBe(lostStreamId);
  });
});

/**
 * Antigravity High on #147: the loss arrives on a finalised turn, before any
 * rolling chunk was answered `lost-stream`. A brief turn, shorter than one
 * interim slice, streams nothing at all, so the browser still holds the old
 * stream id when Restart opens the new lesson.
 */
describe("restart after a brief finalised turn was answered lost", () => {
  it("opens a fresh stream for the new lesson and streams to it, never the old one", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد", "الحمد لله"];
    await mount();
    await openLesson();
    await startLiveTutor();
    expect(callsTo("recitation.startLive")).toHaveLength(1);
    const lostSession = (callsTo("recitation.startLive")[0]?.input.session ?? {}) as { sessionId?: string };

    // A brief turn. Its one rolling chunk reaches the live server and is
    // answered normally…
    await pump(600, VOICE);
    await pump(CHUNK_MS - 400, QUIET);
    expect(await until(() => callsTo("recitation.ingestLiveAudio").length === 1)).toBe(true);
    await settle(4);
    const oldStreamId = callsTo("recitation.ingestLiveAudio")[0]?.input.streamId;

    // …then the server is recycled, and the loss arrives on the finalised
    // turn. No chunk is ever answered `lost-stream` first, so the browser
    // still holds the old stream when Restart opens the new lesson.
    resetLiveTutorSessionsForTests();
    resetContinuousTutorStreamsForTests();
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs, QUIET);
    expect(await until(() => inState("session-lost")(), 3_000)).toBe(true);
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(1);
    expect(callsTo("recitation.ingestLiveAudio")).toHaveLength(1);
    expect(callsTo("recitation.startLive")).toHaveLength(1);

    await click(container.querySelector<HTMLButtonElement>(".handsfree-restart"));
    expect(await until(() => inState("learner-listening")() || inState("learner-speaking")(), 3_000)).toBe(true);
    // A fresh stream, for the new lesson.
    expect(await until(() => callsTo("recitation.startLive").length === 2)).toBe(true);
    const restarted = callsTo("recitation.startLive")[1]?.input.session as { sessionId?: string };
    expect(restarted.sessionId).toBeTruthy();
    expect(restarted.sessionId).not.toBe(lostSession.sessionId);

    // Rolling audio on the new lesson goes to its own stream under its own
    // session, and nothing marks the new lesson lost.
    await pump(CHUNK_MS * 2 + 200, VOICE);
    expect(await until(() => callsTo("recitation.ingestLiveAudio").length > 1)).toBe(true);
    for (const call of callsTo("recitation.ingestLiveAudio").slice(1)) {
      expect((call.input.session as { sessionId: string }).sessionId).toBe(restarted.sessionId);
      expect(call.input.streamId).not.toBe(oldStreamId);
    }
    expect(inState("session-lost")()).toBe(false);
    expect(container.querySelector(".handsfree-lost")).toBeNull();
    expect(container.querySelector(".study-index")?.textContent).toBe("02");
  });
});

/* ------------------- 7, 8, 9: the correction, through the real server */

describe("the correction runs to completion on the real routes", () => {
  it("takes the word as a completed turn, then the ayah, then moves", async () => {
    transcripts = [
      // Rolling audio: the learner skips رَبِّ, and the tracker sees it twice.
      "الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين",
      // The learner says the word the teacher asked for.
      "ربي",
      // And then the whole ayah, correctly.
      "الحمد لله رب العالمين",
    ];
    await mount();
    await openLesson();
    await startLiveTutor();

    await pump(CHUNK_MS * 4 + 400, VOICE);
    expect(await until(() => played.includes(WORD_AUDIO_URL))).toBe(true);
    expect(await until(() => inState("learner-listening")())).toBe(true);

    // The learner answers with the one word. A focused attempt is never
    // streamed: the live contract requires it to be a completed turn, and half
    // of a one-word answer is not an answer.
    await pump(900, VOICE);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    expect(await until(() => callsTo("recitation.evaluateWithTutor").length >= 1)).toBe(true);
    expect(interimChunks().every((call) => call.input.attemptScope === "ayah")).toBe(true);

    const wordAttempt = callsTo("recitation.evaluateWithTutor")[0];
    expect(wordAttempt).toBeTruthy();
    expect((wordAttempt.input.attempt as { attemptScope: string }).attemptScope).toBe("word");
    // The teacher heard it and asked for the whole ayah, and the microphone
    // came back for that — with no press anywhere in between.
    expect(await until(() => inState("learner-listening")())).toBe(true);
    expect(text()).toContain(en.strings["handsfree.scopeAyah"]);
    expect(container.querySelectorAll(".tutor-control")).toHaveLength(0);

    // The learner recites the whole ayah.
    await pump(2_000, VOICE);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    expect(await until(() => callsTo("recitation.evaluateWithTutor").length >= 2)).toBe(true);

    const scopes = callsTo("recitation.evaluateWithTutor")
      .map((call) => (call.input.attempt as { attemptScope: string }).attemptScope);
    expect(scopes).toEqual(["word", "ayah"]);
    // The screen moved, and only because the server's own evaluation of the
    // full ayah completed it.
    expect(await until(() => container.querySelector(".study-index")?.textContent === "03")).toBe(true);
  });
});

/* ------------------------- 15: the Start ordering barrier (BLOCKER 1) */

/**
 * A live stream is bound to a session id **and a revision**, and the server
 * refuses a stale one. `Start Live Tutor` sends a `start` intent that changes
 * that revision — so if the stream is opened while the intent is still in
 * flight, it names the revision the intent is about to replace, is refused, and
 * the lesson runs with no live tracking and nothing on screen to say so.
 *
 * In process, the two orders are indistinguishable: everything resolves in the
 * same tick. So the intent is deliberately slowed here, which is what a real
 * network does for free.
 */
describe("starting cannot race the tutor revision", () => {
  it("does not open a stream until the start intent has been accepted", async () => {
    control().turnDelayMs = 300;
    await mount();
    await openLesson();

    const revisionBefore = await openedSessionRevision();
    await act(async () => { container.querySelector<HTMLButtonElement>(".handsfree-begin")!.click(); });
    await settle(3);

    // The intent is still in flight. Nothing may have bound a stream yet: the
    // only revision available right now is the one `start` is replacing.
    expect(callsTo("tutor.turn")).toHaveLength(1);
    expect(callsTo("recitation.startLive")).toHaveLength(0);

    // Now let it finish.
    expect(await until(() => callsTo("recitation.startLive").length === 1, 3_000)).toBe(true);

    const bound = callsTo("recitation.startLive")[0].input.session as { revision: number };
    // The revision the server produced for the start intent, not the one before
    // it — and never computed in the browser.
    expect(bound.revision).toBe(await openedSessionRevision());
    expect(bound.revision).toBeGreaterThan(revisionBefore);
  });

  it("still needs only one press, and listening begins normally", async () => {
    control().turnDelayMs = 200;
    await mount();
    await openLesson();
    await startLiveTutor();

    expect(await until(() => inState("learner-listening")() || inState("learner-speaking")())).toBe(true);
    // One press, and no control offering to do the next thing.
    expect(container.querySelectorAll(".tutor-control")).toHaveLength(0);

    transcripts = ["الحمد", "الحمد لله"];
    await pump(CHUNK_MS * 2, VOICE);
    expect(await until(() => interimChunks().length > 0)).toBe(true);
    // A stream that bound to a live revision actually works.
    expect(liveAnswers.some((answer) => answer.acknowledgement.status === "applied")).toBe(true);
  });
});

/* ---- 15b: the server forgot the lesson between Study opening and Start */

/**
 * The deployed API is a serverless function, and its tutor sessions live in
 * that instance's memory. When the instance is recycled between Study opening
 * (which runs `tutor.start`) and the learner pressing Start Live Tutor, the
 * `start` intent lands on a fresh instance whose session store is empty — the
 * exact situation `resetLiveTutorSessionsForTests()` below creates. The
 * browser still holds the reference it was given.
 *
 * What the learner saw: the Study screen changed (the tutor panel unmounted
 * on the `lost` answer), no listening state ever appeared, and the microphone
 * was handed straight back.
 */
describe("a server instance recycled between Study opening and Start", () => {
  it("re-opens the lesson and starts listening with one press", async () => {
    await mount();
    await openLesson();

    const firstSessionId = openedSessionId();
    expect(firstSessionId).toMatch(/^[0-9a-f-]{36}$/);
    // The instance that opened this lesson is gone; the next request meets a
    // fresh, empty session store.
    resetLiveTutorSessionsForTests();

    await act(async () => { container.querySelector<HTMLButtonElement>(".handsfree-begin")!.click(); });

    // Still one press. The `lost` start intent is repaired by re-opening the
    // lesson at the same position and retrying the intent, and the learner
    // ends up listening with the microphone still held. The budget is short
    // on purpose: the broken path answers `lost` in milliseconds and
    // listening never arrives, so waiting longer only burns the test timeout.
    expect(await until(() => inState("learner-listening")() || inState("learner-speaking")(), 2_000)).toBe(true);
    // The lesson was re-opened — one more `tutor.start`, at the same ayah.
    // (`openLesson` itself opens one session per ayah it visits: ayah 1 on
    // entering Study, ayah 2 when the word is tapped.)
    expect(callsTo("tutor.start")).toHaveLength(3);
    const firstOpen = callsTo("tutor.start")[1].input as { surah: number; ayah: number };
    expect(firstOpen.ayah).toBe(AYAH_NUMBER);
    const reopened = callsTo("tutor.start")[2].input as { surah: number; ayah: number };
    expect(reopened.surah).toBe(1);
    expect(reopened.ayah).toBe(AYAH_NUMBER);
    // The retried intent names the re-opened session, never the forgotten one.
    const turns = callsTo("tutor.turn");
    expect(turns.length).toBeGreaterThanOrEqual(2);
    const retried = turns[turns.length - 1].input.session as { sessionId: string };
    expect(retried.sessionId).not.toBe(firstSessionId);
    expect(retried.sessionId).toBe(openedSessionId());
    // The microphone was granted for the press and never handed back: the
    // broken behaviour stopped its tracks on the `lost` answer.
    expect(tracks.length).toBeGreaterThanOrEqual(1);
    expect(tracks.every((track) => !track.stopped)).toBe(true);
    // The tutor panel stayed on screen throughout — no `lost` flicker.
    expect(container.querySelector(".handsfree")).toBeTruthy();
  });
});

/* ------------- 16: an ingest response that was lost (BLOCKER 2) */

/**
 * The server processed a chunk, confirmed an omission, moved the Tutor — and
 * the response never arrived. The browser cannot tell that apart from "the
 * request never landed", so it must assume the worst: retry the *same logical
 * input*, byte for byte, and let #63 replay whatever it already committed.
 *
 * Sending the next cumulative chunk instead would be a different question under
 * a different id, and the interruption the learner is owed would be lost.
 */
describe("a live response that never came back", () => {
  /** Wait until `n` chunk requests have been answered one way or another. */
  async function afterChunks(n: number) {
    return until(() => liveAnswers.length + failedChunkAttempts() >= n, 4_000);
  }

  it("A. replays a confirmed omission the browser never heard about", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();

    // Three chunks land normally; the tracker reaches `possible-skip`.
    await pump(CHUNK_MS * 3 + 200, VOICE);
    expect(await afterChunks(3)).toBe(true);
    expect(container.querySelector(".tutor-target")).toBeNull();

    // The fourth is the one that confirms the omission — and its response is
    // lost on the way home.
    injectLiveFault("lost-response", 1);
    const before = transcriptionCalls();
    await pump(CHUNK_MS + 200, VOICE);

    // The browser retried, and the retry is the same logical input.
    expect(await until(() => liveRequests().length >= 5, 4_000)).toBe(true);
    const requests = liveRequests();
    const lost = requests[requests.length - 2];
    const retry = requests[requests.length - 1];
    expect(retry.chunkId).toBe(lost.chunkId);
    expect(retry.sequence).toBe(lost.sequence);
    expect(retry.audioBase64).toBe(lost.audioBase64);
    expect(retry.turnId).toBe(lost.turnId);
    expect(retry.streamId).toBe(lost.streamId);
    expect(retry.captureStartedAtMs).toBe(lost.captureStartedAtMs);
    expect(retry.captureEndedAtMs).toBe(lost.captureEndedAtMs);
    expect(retry.stability).toBe(lost.stability);
    expect(retry.attemptScope).toBe(lost.attemptScope);

    // #63 answered it as a duplicate carrying the original omission.
    const replay = liveAnswers[liveAnswers.length - 1];
    expect(replay.acknowledgement.status).toBe("duplicate");
    expect(replay.event?.targetArabic).toBe(TARGET);
    expect(replay.tutor?.status).toBe("updated");

    // And the browser acted on the replay exactly as on an original: the
    // teacher interrupted, the trusted word played, once.
    expect(await until(() => played.includes(WORD_AUDIO_URL))).toBe(true);
    expect(played.filter((src) => src === WORD_AUDIO_URL)).toHaveLength(1);
    expect(container.querySelectorAll(".tutor-target")).toHaveLength(1);
    expect(container.querySelector(".tutor-target p")?.textContent).toBe(TARGET);

    // The replay cost no transcription: the server returned its committed
    // answer without doing the work again.
    expect(transcriptionCalls()).toBe(before + 1);

    // And nothing produced a second correction.
    await pump(CHUNK_MS * 2, VOICE);
    expect(container.querySelectorAll(".tutor-target")).toHaveLength(1);
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(0);
  });

  it("B. resolves an ordinary lost answer before sending newer audio", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله ال", "الحمد لله الع"];
    await mount();
    await openLesson();
    await startLiveTutor();

    // Lose the very first chunk's response. It committed ordinary tracking.
    injectLiveFault("lost-response", 1);
    await pump(CHUNK_MS + 200, VOICE);
    // The retry runs on its own timer, not on the audio clock.
    expect(await until(() => liveAnswers.length >= 1, 4_000)).toBe(true);
    expect(liveRequests()).toHaveLength(2);

    // Only now is there more audio to send.
    await pump(CHUNK_MS + 200, VOICE);
    expect(await until(() => liveRequests().length >= 3, 4_000)).toBe(true);

    const requests = liveRequests();
    // The second request is the retry of the first, not newer audio.
    expect(requests[1].chunkId).toBe(requests[0].chunkId);
    expect(requests[1].sequence).toBe(requests[0].sequence);
    expect(requests[1].audioBase64).toBe(requests[0].audioBase64);

    // The replay advanced the client's idea of where the server is.
    const replay = liveAnswers[0];
    expect(replay.acknowledgement.status).toBe("duplicate");
    expect(replay.acknowledgement.appliedSequence).toBe(requests[0].sequence);

    // Only then does newer audio go, and it takes the next sequence — no gap,
    // and nothing leapfrogged the unresolved request.
    const sequences = requests.map((request) => request.sequence as number);
    expect(sequences[0]).toBe(1);
    expect(sequences[1]).toBe(1);
    expect(sequences[2]).toBe(2);
    expect(requests[2].chunkId).not.toBe(requests[0].chunkId);
    expect(requests[2].audioBase64).not.toBe(requests[0].audioBase64);
  });

  it("C. retries normally when the request never reached the server", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله ال"];
    await mount();
    await openLesson();
    await startLiveTutor();

    injectLiveFault("unreachable", 1);
    await pump(CHUNK_MS * 2 + 400, VOICE);
    expect(await until(() => liveAnswers.length >= 1, 4_000)).toBe(true);

    const requests = liveRequests();
    // Same request, sent again — and this time the server had never seen it, so
    // it is applied rather than replayed.
    expect(requests[1].chunkId).toBe(requests[0].chunkId);
    expect(requests[1].sequence).toBe(requests[0].sequence);
    expect(liveAnswers[0].acknowledgement.status).toBe("applied");
    expect(liveAnswers[0].acknowledgement.appliedSequence).toBe(1);
  });

  it("D. gives up safely when the live path stays down", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();

    injectLiveFault("unreachable", 50);
    await pump(CHUNK_MS * 4 + 600, VOICE);
    await settle(6);

    const requests = liveRequests();
    // Bounded, and every attempt was the same logical input: newer audio never
    // leapfrogged the one whose outcome was unknown.
    expect(requests.length).toBeLessThanOrEqual(LIVE_RETRY.maxAttempts);
    expect(new Set(requests.map((request) => request.chunkId)).size).toBe(1);
    expect(liveAnswers).toHaveLength(0);

    // Nothing about the Quran was invented to cover the gap.
    expect(container.querySelector(".tutor-target")).toBeNull();
    expect(container.querySelector(".study-index")?.textContent).toBe("02");
    expect(played).not.toContain(WORD_AUDIO_URL);
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(0);

    // And the lesson is not stuck: the learner is still being listened to, and
    // a finalised turn still works.
    expect(inState("learner-listening")() || inState("learner-speaking")()).toBe(true);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    expect(await until(() => callsTo("recitation.evaluateWithTutor").length === 1, 4_000)).toBe(true);
  });
});

/* --------------------------------------- 14: the app never records itself */

describe("the app's own audio is never the learner's", () => {
  it("streams nothing while the trusted word is playing", async () => {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 4 + 400, VOICE);
    await until(() => played.includes(WORD_AUDIO_URL));

    const before = interimChunks().length;
    const submitted = callsTo("recitation.evaluateWithTutor").length;
    // A loud room while the app is the thing making the noise — which is what
    // a phone speaker playing رَبِّ into an open microphone looks like.
    await pump(900, VOICE);
    expect(interimChunks()).toHaveLength(before);
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(submitted);
  });
});

/* ------------------- slice 2: the interruption seen by a staff validation run */

describe("a staff validation run observes the interruption without changing it", () => {
  const RUN_ID = "run_cccccccccccccccccccccccc";
  type LoggedEvent = { type: string; attemptId: string | null; details: Record<string, unknown> };
  const setUrl = (search: string) =>
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(`http://localhost/${search}`);
  const validationLog = () =>
    (window as unknown as { __quranValidationLog?: { events: LoggedEvent[] } }).__quranValidationLog;

  afterEach(() => {
    setUrl("");
    window.sessionStorage.clear();
    delete (window as unknown as { __quranValidationLog?: unknown }).__quranValidationLog;
  });

  async function interruptOnce() {
    transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    await mount();
    await openLesson();
    await startLiveTutor();
    await pump(CHUNK_MS * 4 + 400, VOICE);
    await until(() => played.includes(WORD_AUDIO_URL));
  }

  it("records one tutor.interrupted with the capture closed after the response", async () => {
    window.sessionStorage.clear();
    setUrl(`?validation=1&validationRunId=${RUN_ID}`);
    await interruptOnce();

    // The behaviour is the ordinary one: the word was taught, nothing evaluated.
    expect(played).toContain(WORD_AUDIO_URL);
    expect(callsTo("recitation.evaluateWithTutor")).toHaveLength(0);

    const events = validationLog()?.events ?? [];
    const interrupted = events.filter((event) => event.type === "tutor.interrupted");
    expect(interrupted).toHaveLength(1);
    const [event] = interrupted;
    expect(event.details).toMatchObject({
      source: "server-word-omitted",
      surah: 1,
      ayah: AYAH_NUMBER,
      targetWordIndex: 3,
      captureWasOpen: true,
      acknowledgementStatus: "applied",
    });
    const d = event.details as Record<string, number>;
    expect(d.responseReceivedAtMs).toBeGreaterThanOrEqual(d.requestSentAtMs);
    expect(d.captureClosedAtMs).toBeGreaterThanOrEqual(d.responseReceivedAtMs);
    expect(d.responseToCaptureClosedMs).toBe(d.captureClosedAtMs - d.responseReceivedAtMs);
    expect(event.attemptId).toEqual(expect.any(String));

    // The same capture turn opened in the VAD and was settled by the recorder.
    const lifecycle = events
      .filter((entry) => entry.type === "client.event" && entry.attemptId === event.attemptId)
      .map((entry) => entry.details.kind);
    expect(lifecycle).toContain("vad.turnOpened");
    expect(lifecycle).toContain("capture.turnSettled");
    expect(events.some((entry) => entry.type === "client.event" && entry.details.kind === "stream.opened")).toBe(true);

    // Nothing in the run log names the Quran text or carries audio.
    const serialised = JSON.stringify(events);
    for (const arabic of [TARGET, AYAH_ARABIC, ...transcripts]) expect(serialised).not.toContain(arabic);
    expect(serialised).not.toMatch(/audioBase64|audioHash|transcript/);
  });

  it("an ordinary session records nothing and sends the same requests", async () => {
    window.sessionStorage.clear();
    await interruptOnce();
    expect(played).toContain(WORD_AUDIO_URL);
    expect(validationLog()).toBeUndefined();
    expect(window.sessionStorage.length).toBe(0);
    expect(routerCalls.filter((call) => /validation/i.test(call.name))).toEqual([]);
  });
});

/* ------------------- the lesson store is down, or a limit was reached */

describe("a server that asks the learner to wait", () => {
  const originalWait = LIVE_PAUSE.unavailableMs;
  const setWait = (ms: number) => { (LIVE_PAUSE as { unavailableMs: number }).unavailableMs = ms; };
  beforeEach(() => setWait(60));
  afterEach(() => setWait(originalWait));
  const listening = () => inState("learner-listening")() || inState("learner-speaking")();

  it.each([
    ["store down", { code: "SERVICE_UNAVAILABLE" }, "recorder.temporarilyUnavailable"],
    ["rate limited", { code: "TOO_MANY_REQUESTS", retryAfterSeconds: 0.06 }, "recorder.rateLimited"],
  ] as const)("keeps the place and listens again (%s)", async (_name, refusal, message) => {
    await mount();
    await openLesson();
    await startLiveTutor();
    const session = openedSessionId();
    const opened = callsTo("tutor.start").length;

    control().refuse = refusal;
    await pump(900, VOICE);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    expect(await until(() => text().includes(en.strings[message]!))).toBe(true);
    // Not lost, and not moved.
    expect(inState("session-lost")()).toBe(false);
    expect(container.querySelector(".handsfree-lost")).toBeNull();
    expect(container.querySelector(".study-index")?.textContent).toBe("02");

    control().refuse = undefined;
    // Whatever is asked: the chunk held back while the store was down, the
    // rolling chunk this next turn is long enough to send, and the turn itself.
    transcripts = Array.from({ length: 3 }, () => "الحمد لله رب العالمين");
    // The microphone comes back without a press, and the same lesson goes on.
    expect(await until(listening)).toBe(true);
    await pump(900, VOICE);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    expect(await until(() => container.querySelector(".study-index")?.textContent === "03")).toBe(true);
    expect(callsTo("tutor.start")).toHaveLength(opened);
    expect((callsTo("recitation.evaluateWithTutor").at(-1)?.input.session as { sessionId: string }).sessionId).toBe(session);
  });

  it("says so when Start is pressed, and keeps the lesson for the next press", async () => {
    await mount();
    await openLesson();
    const session = openedSessionId();
    const opened = callsTo("tutor.start").length;
    control().refuse = { code: "SERVICE_UNAVAILABLE" };
    await click(container.querySelector<HTMLButtonElement>(".handsfree-begin"));
    expect(await until(() => text().includes(en.strings["recorder.temporarilyUnavailable"]!))).toBe(true);
    expect(callsTo("tutor.start")).toHaveLength(opened);

    control().refuse = undefined;
    await startLiveTutor();
    expect(listening()).toBe(true);
    expect(openedSessionId()).toBe(session);
    expect(text()).not.toContain(en.strings["recorder.temporarilyUnavailable"]!);
  });

  it("does not hammer a server that cannot open a lesson", async () => {
    control().refuse = { code: "SERVICE_UNAVAILABLE" };
    await mount();
    await openLesson();
    await settle(20);
    // One per ayah visited on the way in; none repeated by re-rendering.
    expect(callsTo("tutor.start").length).toBeLessThanOrEqual(2);
  });
});

/* ------ Phone test, 23 Dec: one word asked for over and over, never made out */

describe("the word is taught, and saying it alone is never made out", () => {
  const spoke = (key: keyof typeof en.strings) => normalizeForSpeech(en.strings[key]!);
  const listening = () => inState("learner-listening")() || inState("learner-speaking")();

  async function say(transcript: string) {
    transcripts = [transcript, transcript, transcript];
    const before = callsTo("recitation.evaluateWithTutor").length;
    await pump(900, VOICE);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    await until(() => callsTo("recitation.evaluateWithTutor").length > before);
    await settle(8);
    await until(listening);
  }

  it("plays the word again, then asks for the ayah, and takes the ayah", async () => {
    await mount();
    await openLesson();
    await startLiveTutor();
    // لله is heard a letter out and رَبِّ is not there at all.
    await say("الحمد للله العالمين");
    expect(container.querySelector(".tutor-target")?.textContent).toContain(TARGET);

    const unclear = "لا أعرف ماذا أفعل";
    await say(unclear);
    const beforeSecond = played.length;
    await say(unclear);
    expect(played.slice(beforeSecond)).toContain(WORD_AUDIO_URL);
    expect(spokenText).toContain(spoke("handsfree.listenToTheWord"));

    await say(unclear);
    expect(spokenText).toContain(spoke("tutor.reciteFullAyah"));
    expect(text()).toContain(en.strings["tutor.reciteFullAyah"]!);
    // Moving on is not hearing it: no such sentence, and no tick on the word.
    expect(spokenText).not.toContain(spoke("tutor.wordRecognised"));
    expect(container.querySelector(".tutor-target.is-resolved")).toBeNull();
    expect(text()).not.toContain(en.strings["feedback.focusedUnclearNext"]!);
    expect(container.querySelector(".study-index")?.textContent).toBe("02");

    await say("الحمد لله رب العالمين");
    expect(await until(() => container.querySelector(".study-index")?.textContent === "03")).toBe(true);
  }, 20_000);

  it("ends hands-free too when the server has ended the lesson", async () => {
    await mount();
    await openLesson();
    await startLiveTutor();
    // A Finish this page does not know of, as from another tab.
    const caller = callerRef.current!;
    const event = { type: "intent", intent: "stop" } as const;
    const current = await caller.tutor.turn({ session: { sessionId: openedSessionId(), revision: 0 }, event });
    if (current.status === "stale") {
      await caller.tutor.turn({ session: { sessionId: openedSessionId(), revision: current.session.revision }, event });
    }
    await say("الحمد لله العالمين");
    expect(await until(() => container.querySelector(".handsfree-begin") !== null)).toBe(true);
    expect(tracks.every((track) => track.stopped)).toBe(true);
  }, 20_000);
});

/* ------------- Phone test, 22 Dec: 1:2 without its last word, then a pause */

describe("the last word is missing, and the learner comes back for it", () => {
  const WITHOUT_LAST = "الحمد لله رب";
  const LAST_WORD = "العالمين";
  const shownAyah = () => container.querySelector(".study-index")?.textContent;
  const listening = () => inState("learner-listening")() || inState("learner-speaking")();
  const controlButton = (key: "handsfree.pause" | "handsfree.resume" | "handsfree.stop") =>
    Array.from(container.querySelectorAll<HTMLButtonElement>(".handsfree-control"))
      .find((node) => (node.textContent ?? "").includes(en.strings[key]!));
  const prompt = () => normalizeForSpeech(en.strings["handsfree.finishTheAyah"]);

  /** One short turn. Its rolling chunk and its review both hear the same words. */
  async function say(transcript: string) {
    transcripts = [transcript, transcript, transcript];
    const before = callsTo("recitation.evaluateWithTutor").length;
    await pump(900, VOICE);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    await until(() => callsTo("recitation.evaluateWithTutor").length > before);
    await settle(8);
  }

  async function stopBeforeTheLastWord() {
    await mount();
    await openLesson();
    await startLiveTutor();
    await say(WITHOUT_LAST);
    expect(shownAyah()).toBe("02");
  }

  /* Phone retest, 23 Dec, at 453d0a6: Finish, Start again, and it "cannot hear
     me at all", under "Stopped for now". */

  it("is listening soon after Finish and Start on a slow connection, and asks the old lesson nothing", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    const old = openedSessionId();
    const from = routerCalls.length;
    control().turnDelayMs = 1_500;
    await act(async () => { controlButton("handsfree.stop")!.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>(".handsfree-begin")!.click(); });
    // Not a screen that looks ready to be recited to.
    const begin = container.querySelector<HTMLButtonElement>(".handsfree-begin");
    expect(begin?.disabled).toBe(true);
    expect(begin?.textContent).toContain(en.strings["tutor.checking"]);

    expect(await until(listening, 5_000)).toBe(true);
    control().turnDelayMs = 0;
    const toOld = routerCalls.slice(from).filter((call) => (call.input.session as { sessionId?: string } | undefined)?.sessionId === old);
    expect(toOld.map((call) => (call.input.event as { intent?: string } | undefined)?.intent)).toEqual(["stop"]);
    await say("الحمد لله رب العالمين");
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 15_000);

  /** The next `count` microphones look healthy and carry nothing at all. */
  function giveSilentMicrophones(count: number) {
    const devices = navigator.mediaDevices as unknown as { getUserMedia: () => Promise<unknown> };
    const real = devices.getUserMedia;
    let left = count;
    devices.getUserMedia = async () => {
      const stream = await real();
      if (left > 0) { left -= 1; tracks[tracks.length - 1].silent = true; }
      return stream;
    };
  }
  async function restart() {
    await click(controlButton("handsfree.stop"));
    await startLiveTutor();
  }

  it("keeps asking for a working microphone when the restarted one carries nothing", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    giveSilentMicrophones(2);
    await restart();
    // Reciting into it the whole time, as on the phone.
    for (let tries = 0; tries < 4; tries += 1) { await pump(3_000, QUIET); await settle(8); }
    expect(await until(listening)).toBe(true);
    await say("الحمد لله رب العالمين");
    expect(await until(() => shownAyah() === "03")).toBe(true);
    expect(tracks.filter((track) => !track.stopped)).toHaveLength(1);
  }, 20_000);

  it("offers Carry on rather than a false Listening when no restarted microphone works", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    giveSilentMicrophones(4);
    await restart();
    for (let tries = 0; tries < 6 && !controlButton("handsfree.resume"); tries += 1) {
      const given = tracks.length;
      await pump(3_000, QUIET);
      // Each request but the first waits a moment, in real time.
      await until(() => tracks.length > given || Boolean(controlButton("handsfree.resume")), 1_500);
    }
    expect(await until(() => Boolean(controlButton("handsfree.resume")))).toBe(true);
    expect(listening()).toBe(false);
    expect(container.textContent).toContain(en.strings["handsfree.micSilent"]);
    // The press asks for the microphone afresh, and this one works.
    await click(controlButton("handsfree.resume"));
    expect(await until(listening, 6_000)).toBe(true);
    await say("الحمد لله رب العالمين");
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 25_000);

  describe("what the phone-test box shows", () => {
    it("shows what was heard and why, on a Preview build", async () => {
      vi.stubEnv("VITE_PREVIEW_DIAGNOSTICS", "1");
      await stopBeforeTheLastWord();
      await pump(1_000, QUIET);
      const lines = container.querySelector('[data-testid="transcript-lines"]')?.textContent ?? "";
      expect(lines).toContain(WITHOUT_LAST);
      expect(lines).toContain("1:2 ayah");
      expect(lines).toContain("partial_progress");
      expect(text()).toMatch(/Loudest \d\.\d{3}, needs \d\.\d{3}/);
    });

    it("never shows it anywhere else", async () => {
      await stopBeforeTheLastWord();
      await pump(1_000, QUIET);
      expect(container.querySelector('[data-testid="transcript-lines"]')).toBeNull();
    });
  });

  it("asks for the rest of the ayah instead of staying silent, then takes only that word", async () => {
    await stopBeforeTheLastWord();
    expect(await until(listening)).toBe(true);
    expect(spokenText).toContain(prompt());
    // An unfinished ayah is not a mistake: nothing is called missed.
    expect(spokenText).not.toContain(normalizeForSpeech(en.strings["tutor.wordMissed"]));

    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  });

  it("hears the last word after Pause and Carry on, and asks for it again", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    await click(controlButton("handsfree.pause"));
    const before = spokenText.length;
    await click(controlButton("handsfree.resume"));
    expect(await until(listening)).toBe(true);
    expect(spokenText.slice(before)).toContain(prompt());
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  });

  it("listens again when Carry on is pressed before the server has answered Pause", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    control().turnDelayMs = 150;
    await act(async () => { controlButton("handsfree.pause")!.click(); });
    await act(async () => { controlButton("handsfree.resume")!.click(); });
    expect(await until(() => callsTo("tutor.turn").filter((call) => (call.input.event as { intent: string }).intent === "resume").length > 0)).toBe(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
    expect(await until(listening)).toBe(true);
    control().turnDelayMs = 0;
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  });

  it.each(["pause", "resume"] as const)("listens again when the %s request never reaches the server", async (lost) => {
    await stopBeforeTheLastWord();
    await until(listening);
    if (lost === "pause") control().failNext = { name: "tutor.turn", remaining: 1 };
    await click(controlButton("handsfree.pause"));
    if (lost === "resume") control().failNext = { name: "tutor.turn", remaining: 1 };
    await click(controlButton("handsfree.resume"));
    expect(await until(listening, 6_000)).toBe(true);
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 15_000);

  it("listens again when the Carry on request never answers", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    await click(controlButton("handsfree.pause"));
    control().failNext = { name: "tutor.turn", remaining: 1, hangs: true };
    await click(controlButton("handsfree.resume"));
    expect(await until(listening, 10_000)).toBe(true);
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 20_000);

  it.each(["after", "before"] as const)("does not listen until the server has answered Carry on, pressed %s Pause was", async (when) => {
    await stopBeforeTheLastWord();
    await until(listening);
    if (when === "after") await click(controlButton("handsfree.pause"));
    control().turnDelayMs = 2_600;
    if (when === "before") await act(async () => { controlButton("handsfree.pause")!.click(); });
    await act(async () => { controlButton("handsfree.resume")!.click(); });
    // Longer than the fallback that opens an idle microphone waits.
    expect(await until(listening, 2_200)).toBe(false);
    expect(await until(listening, 8_000)).toBe(true);
    control().turnDelayMs = 0;
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 20_000);

  it("listens when Start follows Finish before the server has answered", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    // Finish and Start, one straight after the other, on a slow connection.
    control().turnDelayMs = 120;
    await act(async () => { controlButton("handsfree.stop")!.click(); });
    await startLiveTutor();
    expect(await until(listening)).toBe(true);
    expect(text()).not.toContain(en.strings["tutor.stopped"]!);
  }, 15_000);

  it("starts a lesson that listens after Finish, on the same ayah", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    const first = openedSessionId();
    await click(controlButton("handsfree.stop"));
    expect(container.querySelector(".handsfree-begin")).toBeTruthy();

    await startLiveTutor();
    // The report: tutor on, "Stopped for now", Pause/Finish, microphone deaf.
    expect(listening()).toBe(true);
    expect(text()).not.toContain(en.strings["tutor.stopped"]!);
    expect(shownAyah()).toBe("02");
    expect(openedSessionId()).not.toBe(first);

    // Finish ended that recitation, so the new lesson wants the whole ayah.
    await say("الحمد لله رب العالمين");
    expect(await until(() => shownAyah() === "03")).toBe(true);
  });

  it("keeps the new lesson when an old recording's answer says its lesson is gone", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    control().reviewDelayMs = 2_000;
    control().reviewLost = true;
    const reviews = callsTo("recitation.evaluateWithTutor").length;
    await say(LAST_WORD);
    expect(await until(() => callsTo("recitation.evaluateWithTutor").length > reviews)).toBe(true);
    await click(controlButton("handsfree.stop"));
    await startLiveTutor();
    expect(await until(() => control().reviewLost === false, 4_000)).toBe(true);
    control().reviewDelayMs = 0;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(await until(listening)).toBe(true);
    await say("الحمد لله رب العالمين");
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 20_000);

  it("listens again when the lesson moved on without this screen", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    // Another request saved first: the reference this browser holds is old.
    await callerRef.current!.tutor.turn({
      session: { sessionId: openedSessionId(), revision: await openedSessionRevision() },
      event: { type: "intent", intent: "start" },
    });
    await say(LAST_WORD);
    expect(await until(listening)).toBe(true);
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  });

  it("listens again when the recording could not be reviewed", async () => {
    await stopBeforeTheLastWord();
    await until(listening);
    control().failNext = { name: "recitation.evaluateWithTutor", remaining: 1 };
    await say(LAST_WORD);
    expect(await until(listening, 6_000)).toBe(true);
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  });

  it("teaches the skipped word when the last one comes back joined to its و", async () => {
    await mount();
    await openLesson();
    await startLiveTutor();
    // رب left out, as a transcriber really writes it.
    await say("الحمد لله والعالمين");
    expect(await until(() => played.includes(WORD_AUDIO_URL))).toBe(true);
    expect(spokenText).toContain(normalizeForSpeech(en.strings["tutor.wordMissed"]));
    expect(spokenText).not.toContain(prompt());
    expect(shownAyah()).toBe("02");
  });

  it("teaches the last word instead of asking for it a second time", async () => {
    await stopBeforeTheLastWord();
    expect(await until(listening)).toBe(true);
    expect(spokenText).toContain(prompt());
    const asked = spokenText.length;
    await say(WITHOUT_LAST);
    expect(await until(() => played.some((url) => url.endsWith("001_002_004.mp3")))).toBe(true);
    expect(spokenText.slice(asked)).not.toContain(prompt());
    expect(shownAyah()).toBe("02");
  });

  /* Phone retest, 22 Dec night: the neural voice answered 501, so the phone's
     own voice spoke, and the microphone never heard the learner again. */

  it.each(["mutes-track", "interrupts-context", "kills-context", "cuts-signal"] as const)(
    "still hears the learner after the phone's own voice speaks (%s)",
    async (effect) => {
      phoneVoice = effect;
      await stopBeforeTheLastWord();
      expect(spokenText).toContain(prompt());
      await until(listening);
      await pump(3_200, QUIET);
      await until(listening);

      await click(controlButton("handsfree.pause"));
      await click(controlButton("handsfree.resume"));
      expect(await until(() => spokenText.includes(normalizeForSpeech(en.strings["handsfree.carryOn"])))).toBe(true);
      await until(listening);
      await pump(3_200, QUIET);
      expect(await until(listening)).toBe(true);
      await say(LAST_WORD);
      expect(await until(() => shownAyah() === "03")).toBe(true);
      // Never two microphones at once: every one given up was released.
      expect(tracks.filter((track) => !track.stopped)).toHaveLength(1);
    }, 15_000);

  it("offers Carry on when the browser will not give the microphone back, and that press works", async () => {
    phoneVoice = "mutes-track";
    await stopBeforeTheLastWord();
    microphoneRefused = true;
    await until(listening);
    await pump(2_000, QUIET);
    // Not "Listening" to a dead microphone: the press that can reopen it.
    expect(await until(() => Boolean(controlButton("handsfree.resume")))).toBe(true);
    microphoneRefused = false;
    phoneVoice = "harmless";
    await click(controlButton("handsfree.resume"));
    expect(await until(listening, 6_000)).toBe(true);
    await say(LAST_WORD);
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 15_000);

  it("keeps trying to listen when Carry on is pressed while a recording is still being checked", async () => {
    await mount();
    await openLesson();
    await startLiveTutor();
    transcripts = [WITHOUT_LAST, WITHOUT_LAST, WITHOUT_LAST];
    // Longer than Carry on, its sentence and the first try at listening again.
    control().reviewDelayMs = 4_000;
    await pump(900, VOICE);
    await pump(VOICE_ACTIVITY_DEFAULTS.endOfTurnSilenceMs + 300, QUIET);
    await click(controlButton("handsfree.pause"));
    await click(controlButton("handsfree.resume"));
    expect(listening()).toBe(false);
    expect(await until(listening, 8_000)).toBe(true);
    // The recording that was being checked belongs to before the pause.
    control().reviewDelayMs = 0;
    await say("الحمد لله رب العالمين");
    expect(await until(() => shownAyah() === "03")).toBe(true);
  }, 20_000);
});
