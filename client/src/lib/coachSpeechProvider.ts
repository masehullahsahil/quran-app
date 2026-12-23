/**
 * Coaching-voice providers: who speaks the teacher's sentences, and how the
 * next one plugs in.
 *
 * The browser's speech synthesiser is what ships today. It is robotic on most
 * platforms and simply absent for Pashto, Dari and Urdu on many of them, so
 * the lesson never depends on it: every coaching sentence is on screen whether
 * or not it was spoken, and a missing voice resolves to showing the sentence
 * rather than reading it in a language the learner did not choose.
 *
 * This module is the seam where a natural neural voice plugs in later:
 *
 * - `CoachSpeechProvider` is the interface. The lesson code speaks through it
 *   and never touches `speechSynthesis` or a network call directly.
 * - `BrowserCoachSpeechProvider` is the fallback that ships now.
 * - `ServerNeuralCoachSpeechProvider` is the extension point for a
 *   server-proxied neural TTS voice. It carries no vendor, no URL and no key:
 *   the deployer configures a same-origin endpoint that holds the vendor
 *   credential server-side (see docs/coaching-voice.md). Until that endpoint
 *   is configured it reports itself unavailable and the browser fallback is
 *   used.
 * - `createCoachSpeechProvider` chains them: neural first when configured,
 *   browser next, on-screen text when neither can speak the language.
 *
 * ## The rule that crosses every provider
 *
 * A request is a key, never text (`@shared/coachSpeech`). There is no
 * parameter that could carry Quranic Arabic, a transcript, or model prose
 * into a synthesiser — the mistake of passing the wrong text is removed by
 * removing the text parameter. The key must be on `SPEAKABLE_COACH_KEYS`;
 * the browser resolves it with the client's locale pack, the neural
 * endpoint resolves it server-side and rejects anything not allowlisted.
 * Adding a new speakable sentence still means adding its key to
 * `SPEAKABLE_COACH_KEYS` — there is no other door.
 */
import type { StringKey } from "@locales/index";
import type { SupportedLanguageCode } from "@shared/languages";
import {
  isSpeakableCoachKey,
  isSpeakableCoachParamKey,
  type CoachSpeechParams,
  type CoachSpeechRequest,
  type CoachSpeechSynthesisRequest,
} from "@shared/coachSpeech";
import {
  findCoachVoice,
  speakResolvedCoachingText,
  waitForCoachVoices,
  type CoachProsody,
  type CoachSpeechOutcome,
  type CoachVoicePicker,
  type SpeechLike,
} from "./coachSpeech";

export type { CoachSpeechRequest };

/**
 * Resolves a speakable key in the requested language. Callers pass the `t`
 * they already render with, so the voice always says the sentence on screen.
 * Params here are already flattened — key references resolved, numbers kept —
 * so this never sees a raw interpolation slot.
 */
export type CoachSpeechTextResolver = (
  key: StringKey,
  params: Record<string, string | number> | undefined,
  language: SupportedLanguageCode,
) => string;

/**
 * Punctuation the synthesiser would read awkwardly, normalised before
 * speaking. Conservative: only the patterns that read as words ("dot dot
 * dot") or swallow the sentence. Locale strings carry no markdown, so none
 * is stripped.
 */
export function normalizeForSpeech(text: string): string {
  return text
    .replace(/[…]/g, ", ")
    .replace(/\.{2,}/g, ", ")
    .replace(/[—–]/g, ", ")
    .replace(/([!?])\1+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Order the platform's voices for a teaching language, best first.
 *
 * The filter is the strict rule from `findCoachVoice`: only voices whose
 * language subtag matches the requested language survive, so an English
 * voice can never be ranked for Pashto. Within the survivors, voices whose
 * names advertise natural or neural synthesis sort first — this is a
 * preference, not a promise: on a platform with one robotic voice the robot
 * still wins over silence, and the sentence is on screen either way.
 */
export function rankCoachVoices(
  voices: readonly SpeechSynthesisVoice[],
  language: SupportedLanguageCode,
): SpeechSynthesisVoice[] {
  const wanted = language.split("-")[0].toLowerCase();
  const matching = voices.filter(
    (voice) => (voice.lang ?? "").toLowerCase().split("-")[0] === wanted,
  );
  const naturalness = (voice: SpeechSynthesisVoice): number => {
    const name = `${voice.name ?? ""} ${voice.voiceURI ?? ""}`.toLowerCase();
    let score = 0;
    if (/natural|neural/.test(name)) score += 3;
    if (/google|microsoft|samantha|zira|david|karen|moira|tessa|fiona|daniel/.test(name)) score += 2;
    if (/enhanced|premium/.test(name)) score += 1;
    if (/robot|espeak|festival/.test(name)) score -= 2;
    return score;
  };
  return [...matching].sort((a, b) => naturalness(b) - naturalness(a));
}

/**
 * Pace per teaching language. Instruction is read a touch slower than
 * conversation; in the learner's second language slower still — but never
 * dragging. 1 is the platform's normal rate.
 */
export const COACH_PROSODY: Record<SupportedLanguageCode, CoachProsody> = {
  en: { rate: 0.98, pitch: 1 },
  ps: { rate: 0.92, pitch: 1 },
  "fa-AF": { rate: 0.92, pitch: 1 },
  ur: { rate: 0.92, pitch: 1 },
  ar: { rate: 0.94, pitch: 1 },
};

const naturalVoicePicker: CoachVoicePicker = (voices, language) =>
  rankCoachVoices(voices, language)[0] ?? null;

export type CoachSpeechEvents = {
  /**
   * Which utterance event settled the step. Lets the caller distinguish a
   * voice that finished from one that errored — the hands-free orchestrator
   * needs this for its backstop and mic-reopen timing.
   */
  onUtteranceEnd?: (reason: "end" | "error") => void;
  /**
   * Fires when the composite begins an attempt with one of its providers,
   * before that provider's `speak()` runs. Lets the caller arm
   * provider-appropriate liveness checks: the 400ms speechSynthesis silence
   * probe is only meaningful for the browser voice — the neural voice is
   * still fetching its audio at that point, and probing it would cancel
   * every neural utterance before it begins.
   */
  onProviderAttempt?: (providerId: string) => void;
  /**
   * Aborts this one request. A request whose signal has aborted never starts
   * audio: the neural fetch is aborted, and a response, blob or decode that
   * lands afterwards is discarded *before* anything plays. The composite
   * also stops trying further providers. The hands-free orchestrator aborts
   * it when a plan is superseded, disabled or unmounted, so a late network
   * answer can never sound under the re-opened microphone.
   */
  signal?: AbortSignal;
};

export interface CoachSpeechProvider {
  /** Stable identifier for instrumentation: "browser" | "server-neural" | ... */
  readonly id: string;
  /**
   * Whether this provider can speak this language right now: a matching
   * voice present, a configured endpoint reachable. Never true on the basis
   * of a nearby language — a missing Pashto voice is not covered by English.
   */
  canSpeak(language: SupportedLanguageCode): boolean | Promise<boolean>;
  /**
   * Speak the request. Resolves with what happened; `events.onUtteranceEnd`
   * fires on end/error for speech that actually started. `cancel()` settles
   * a pending speak as not-spoken, so a cancelled voice never leaves a
   * promise hanging — the orchestrator's own backstop stays the authority on
   * when the microphone re-opens.
   */
  speak(request: CoachSpeechRequest, events?: CoachSpeechEvents): Promise<CoachSpeechOutcome>;
  /** Stop whatever this provider is saying, if anything. Idempotent. */
  cancel(): void;
  /**
   * Unlock audio playback on a user gesture. Browsers block `audio.play()`
   * without user activation (autoplay policy); in hands-free mode there is
   * no click before the teacher speaks, so the element-based playback is
   * rejected and the provider falls back to silence. A provider that plays
   * through Web Audio uses this to create/resume its AudioContext on the
   * gesture — a running context plays decoded buffers without per-play
   * gestures. Optional; providers that don't need it omit it.
   */
  unlockAudio?: () => void;
  /**
   * Let go of the audio device when the lesson ends. A graph left open keeps
   * the phone in the mode of the old lesson when the next one asks for the
   * microphone; without it, a restart begins as the first start did.
   */
  releaseAudio?: () => void;
}

export type BrowserCoachSpeechOptions = {
  synthesis?: SpeechLike | null;
  /**
   * Resolves the request's key in the request's language. The browser has no
   * locale pack of its own; the caller passes the `t` it renders with, so
   * the voice and the screen can never disagree.
   */
  resolveText?: CoachSpeechTextResolver;
};

/**
 * The browser's own synthesiser, with natural-voice preference and
 * per-language prosody on top of the strict never-substitute voice rule.
 *
 * Key-only: the key is checked against the allowlist, resolved through
 * `resolveText`, and only the resolved coaching sentence reaches the
 * synthesiser. A request carrying any other property (a smuggled `text`,
 * a transcript) is ignored — the provider reads `messageKey` and nothing
 * else.
 */
export class BrowserCoachSpeechProvider implements CoachSpeechProvider {
  readonly id = "browser";
  private synthesis: SpeechLike | null | undefined;
  private resolveText: CoachSpeechTextResolver | undefined;
  /** Pending speaks, settled as not-spoken when `cancel()` runs. */
  private pending = new Set<(outcome: CoachSpeechOutcome) => void>();

  constructor(synthesis?: SpeechLike | null, resolveText?: CoachSpeechTextResolver);
  constructor(options?: BrowserCoachSpeechOptions);
  constructor(
    synthesisOrOptions?: SpeechLike | null | BrowserCoachSpeechOptions,
    resolveText?: CoachSpeechTextResolver,
  ) {
    if (synthesisOrOptions !== null && typeof synthesisOrOptions === "object" && !("speak" in synthesisOrOptions)) {
      this.synthesis = synthesisOrOptions.synthesis;
      this.resolveText = synthesisOrOptions.resolveText;
    } else {
      this.synthesis = synthesisOrOptions as SpeechLike | null | undefined;
      this.resolveText = resolveText;
    }
  }

  async canSpeak(language: SupportedLanguageCode): Promise<boolean> {
    const synthesis = this.resolveSynthesis();
    if (!synthesis || typeof SpeechSynthesisUtterance !== "function") return false;
    // Warm the voice list: on platforms that load voices asynchronously (iOS
    // Safari) the first read is empty and the teacher would stay silent.
    // Bounded, and a no-op once the platform has reported its voices.
    const voices = await waitForCoachVoices(synthesis);
    return findCoachVoice(voices, language) !== null;
  }

  /**
   * Flatten interpolation params for the text resolver. Numbers pass
   * through; key references are validated against
   * `SPEAKABLE_COACH_PARAM_KEYS` and resolved in the requested language,
   * recursively for their own params. Returns null when a param is not a
   * number or an allowlisted key reference — the sentence is then refused,
   * never spoken half-resolved.
   */
  private resolveParams(
    params: CoachSpeechParams | undefined,
    language: SupportedLanguageCode,
  ): Record<string, string | number> | undefined | null {
    if (!params) return undefined;
    if (!this.resolveText) return null;
    const resolveText = this.resolveText;
    const flat: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(params)) {
      if (typeof value === "number") {
        flat[name] = value;
        continue;
      }
      if (typeof value !== "object" || value === null || !isSpeakableCoachParamKey(value.key)) {
        return null;
      }
      const nested = this.resolveParams(value.params, language);
      if (nested === null) return null;
      flat[name] = resolveText(value.key, nested, language);
    }
    return flat;
  }

  async speak(request: CoachSpeechRequest, events?: CoachSpeechEvents): Promise<CoachSpeechOutcome> {
    // The allowlist is the lock: a key that is not on it is not spoken,
    // whatever else the caller believed it was passing.
    if (!isSpeakableCoachKey(request.messageKey)) {
      return { spoken: false, reason: "not-speakable" };
    }
    if (!this.resolveText) {
      return { spoken: false, reason: "not-speakable" };
    }
    // Params are the second lock: every string-typed fragment must be a
    // reference to a key on SPEAKABLE_COACH_PARAM_KEYS, resolved here in the
    // learner's language. A raw string — Quran text smuggled as `nextStep`,
    // say — has no slot to enter through and is refused, not spoken.
    const params = this.resolveParams(request.params, request.language);
    if (params === null) {
      return { spoken: false, reason: "not-speakable" };
    }
    const text = normalizeForSpeech(this.resolveText(request.messageKey, params, request.language));
    if (!text) return { spoken: false, reason: "not-speakable" };
    const synthesis = this.resolveSynthesis();
    // Same warm-up as canSpeak: the composite calls canSpeak first, but a
    // direct speak must not race voice loading either.
    if (synthesis) await waitForCoachVoices(synthesis);
    return new Promise<CoachSpeechOutcome>((resolve) => {
      this.pending.add(resolve);
      const settle = (outcome: CoachSpeechOutcome) => {
        if (this.pending.delete(resolve)) resolve(outcome);
      };
      // `speakResolvedCoachingText` fires `onDone` synchronously when it does
      // not speak, so the outcome cannot be closed over before it exists.
      let result: CoachSpeechOutcome | null = null;
      let doneFired = false;
      const outcome = speakResolvedCoachingText({
        text,
        language: request.language,
        muted: request.muted,
        synthesis,
        pickVoice: naturalVoicePicker,
        prosody: COACH_PROSODY[request.language],
        onDone: () => {
          doneFired = true;
          if (result) settle(result);
        },
        onUtteranceEnd: events?.onUtteranceEnd,
      });
      result = outcome;
      // Not spoken (or an already-settled fake): resolve now. When speech
      // starts, the utterance's onend/onerror resolves through `onDone`.
      if (doneFired || !outcome.spoken) settle(outcome);
    });
  }

  cancel(): void {
    // A cancelled voice settles its promise as not-spoken: callers waiting
    // on it learn it stopped, and no dangling promise outlives the utterance.
    // `speakResolvedCoachingText`'s own `onDone` becomes a no-op after this.
    this.pending.forEach((resolve) => resolve({ spoken: false, reason: "provider-unavailable" }));
    this.pending.clear();
    try {
      this.resolveSynthesis()?.cancel();
    } catch { /* already torn down */ }
  }

  private resolveSynthesis(): SpeechLike | null {
    if (this.synthesis !== undefined) return this.synthesis;
    return typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
  }
}

/**
 * Configuration for the server-proxied neural voice.
 *
 * Everything a vendor needs lives behind `endpoint`, on the app's own
 * origin, and the vendor credential lives server-side — never in the client,
 * never in this file, never in the repository. Until `enabled` is true and
 * `endpoint` is set, this provider reports itself unavailable and the
 * browser fallback carries the lesson.
 */
export type NeuralCoachSpeechConfig = {
  enabled: boolean;
  /**
   * Same-origin endpoint that accepts `{ messageKey, language, params }`
   * (see `CoachSpeechSynthesisRequest`) and returns audio bytes (e.g.
   * `audio/mpeg`). It resolves the key with the server's locale packs and
   * rejects any key not in `SPEAKABLE_COACH_KEYS` — it never accepts text.
   * Example: `"/api/coach-speech"`.
   */
  endpoint?: string;
  /** Languages the configured vendor voices cover. */
  languages?: readonly SupportedLanguageCode[];
};

type AudioLike = {
  src: string;
  play: () => Promise<void> | void;
  pause: () => void;
  onended: ((this: GlobalEventHandlers, ev: Event) => unknown) | null;
  onerror: ((this: GlobalEventHandlers, ev: Event) => unknown) | null;
};

/**
 * A natural neural teacher voice, served through the app's own backend.
 *
 * The client never talks to the TTS vendor and never sends text: it POSTs
 * the allowlisted key, and the endpoint resolves the sentence server-side.
 * If the endpoint is unconfigured, unreachable, or returns an error,
 * the outcome is `{spoken: false, reason: "provider-unavailable"}` and the
 * composite falls through to the browser voice — the lesson continues on
 * screen.
 */
/**
 * TEMPORARY diagnostic for the neural voice issue. Records each step of the
 * last speak() attempt so the UI can display what actually happened.
 * Remove once the neural voice is confirmed working.
 */
export interface NeuralDiagnostic {
  timestamp: string;
  messageKey: string;
  language: string;
  canSpeak: boolean;
  audioCtxState: string | null;
  fetchStatus: number | null;
  fetchOk: boolean | null;
  blobSize: number | null;
  playbackPath: "web-audio" | "element" | null;
  outcome: string;
  error: string | null;
}

let lastNeuralDiagnostic: NeuralDiagnostic | null = null;

/** Returns the diagnostic from the last neural speak() attempt. */
export function getLastNeuralDiagnostic(): NeuralDiagnostic | null {
  return lastNeuralDiagnostic;
}

function recordDiagnostic(d: NeuralDiagnostic): void {
  lastNeuralDiagnostic = d;
  // Also expose globally for easy console inspection
  try {
    (window as unknown as { __neuralDiagnostic?: NeuralDiagnostic }).__neuralDiagnostic = d;
  } catch {
    /* ignore */
  }
}

/** How far a sentence got through Web Audio, for the diagnostic. */
type WebAudioProgress = { stage: "decoding" | "playing"; failure: string | null };

const WEB_AUDIO_WAKE_MS = 300;
const WEB_AUDIO_WATCH_MS = 250;
const WEB_AUDIO_STALL_MS = 1_000;
const WEB_AUDIO_END_GRACE_S = 0.5;

/** Older iPhones answer `decodeAudioData` through callbacks and return nothing. */
function decodeAudio(ctx: AudioContext, bytes: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const decoding = ctx.decodeAudioData(bytes, resolve, (error) => reject(error ?? new Error("decode"))) as Promise<AudioBuffer> | undefined;
    decoding?.then(resolve, reject);
  });
}

/** The endpoint's own short code for why it did not answer with audio. */
async function refusalReason(response: Response): Promise<string | null> {
  try {
    const body = await response.json() as { error?: unknown } | null;
    return typeof body?.error === "string" ? body.error.slice(0, 60) : null;
  } catch {
    return null;
  }
}

export class ServerNeuralCoachSpeechProvider implements CoachSpeechProvider {
  readonly id = "server-neural";
  private current: AudioLike | null = null;
  /** Pending speaks, settled as not-spoken when `cancel()` runs. */
  private pending = new Set<(outcome: CoachSpeechOutcome) => void>();
  /**
   * Web Audio context, created and resumed on a user gesture via
   * `unlockAudio()`. A running context plays decoded audio buffers without
   * per-play user activation — the `<audio>` element path is rejected by the
   * browser's autoplay policy in hands-free mode, where no click precedes
   * the teacher's speech.
   */
  private audioCtx: AudioContext | null = null;
  private webSource: AudioBufferSourceNode | null = null;
  /**
   * Bumped by every `cancel()` (and so by every new `speak()`, which cancels
   * first). A speak whose generation is no longer current is stale: whatever
   * its fetch, blob or decode later returns is discarded before playback.
   * Without this, `cancel()` during the fetch found nothing to stop — no
   * audio existed yet — and the late response started playing anyway.
   */
  private generation = 0;
  /**
   * The server has no neural voice at all. That does not change while the page
   * is open, and asking again before every sentence only delays the fallback.
   */
  private notConfigured = false;
  /** Aborts the fetch of the speak in flight, if any. */
  private inflight: AbortController | null = null;

  constructor(
    private config: NeuralCoachSpeechConfig,
    /**
     * The default fetch stays bound to the global object: the native
     * `fetch` throws "Illegal invocation" when called with any other
     * `this` (Chrome), and storing the bare reference then calling it as
     * `this.fetchImpl(...)` does exactly that — the neural voice never
     * reached the server (real-device badge, 2026-11-14). The wrapper
     * resolves the global at call time, so construction never throws
     * where no global fetch exists, and injected implementations are
     * untouched.
     */
    private fetchImpl: typeof fetch = (...args: Parameters<typeof fetch>) =>
      fetch.call(globalThis, ...args),
    private createAudio: () => AudioLike = () => new Audio(),
  ) {}

  canSpeak(language: SupportedLanguageCode): boolean {
    return (
      !this.notConfigured &&
      this.config.enabled === true &&
      typeof this.config.endpoint === "string" &&
      this.config.endpoint.length > 0 &&
      (this.config.languages ?? []).includes(language)
    );
  }

  /**
   * Unlock Web Audio playback. Must be called on a user gesture (for
   * example, the press that starts hands-free mode). Creates the
   * AudioContext and resumes it; once running, `speak()` decodes the
   * fetched MP3 and plays it through the context, which the autoplay
   * policy permits without a per-play gesture. Safe to call repeatedly.
   */
  unlockAudio(): void {
    try {
      if (!this.audioCtx) {
        const Ctor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        this.audioCtx = new Ctor();
      }
      // Anything but running: an iPhone also reports "interrupted".
      if (this.audioCtx.state !== "running") {
        void this.audioCtx.resume();
      }
    } catch {
      // Web Audio unavailable here; speak() keeps the <audio> element path.
      this.audioCtx = null;
    }
  }

  releaseAudio(): void {
    this.cancel();
    const ctx = this.audioCtx;
    this.audioCtx = null;
    try { void Promise.resolve(ctx?.close?.()).catch(() => {}); } catch { /* already closed */ }
  }

  async speak(request: CoachSpeechRequest, events?: CoachSpeechEvents): Promise<CoachSpeechOutcome> {
    const diag: NeuralDiagnostic = {
      timestamp: new Date().toISOString(),
      messageKey: String(request.messageKey),
      language: String(request.language),
      canSpeak: false,
      audioCtxState: this.audioCtx ? this.audioCtx.state : null,
      fetchStatus: null,
      fetchOk: null,
      blobSize: null,
      playbackPath: null,
      outcome: "pending",
      error: null,
    };
    if (!isSpeakableCoachKey(request.messageKey)) {
      diag.outcome = "not-speakable-key";
      recordDiagnostic(diag);
      return { spoken: false, reason: "not-speakable" };
    }
    diag.canSpeak = this.canSpeak(request.language);
    if (!diag.canSpeak) {
      diag.outcome = "canSpeak-false";
      recordDiagnostic(diag);
      return { spoken: false, reason: "provider-unavailable" };
    }
    // Key-only on the wire: the endpoint resolves the sentence itself. A key
    // is meaningless without its language, and params travel so the server
    // can substitute them — it validates the key first, always.
    const body: CoachSpeechSynthesisRequest = {
      messageKey: request.messageKey,
      language: request.language,
      ...(request.params ? { params: request.params } : {}),
    };
    this.cancel();
    const generation = this.generation;
    const external = events?.signal;
    const stale = () => generation !== this.generation || external?.aborted === true;
    const cancelled = (): CoachSpeechOutcome => {
      diag.outcome = "cancelled";
      recordDiagnostic(diag);
      return { spoken: false, reason: "provider-unavailable" };
    };
    if (stale()) return cancelled();
    const controller = new AbortController();
    this.inflight = controller;
    // The caller's own abort cancels this request, and only this one: a newer
    // speak has already moved the generation on and is left alone.
    const onExternalAbort = () => {
      if (generation === this.generation) this.cancel();
    };
    external?.addEventListener("abort", onExternalAbort, { once: true });
    try {
      const response = await this.fetchImpl(this.config.endpoint as string, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (stale()) return cancelled();
      diag.fetchStatus = response.status;
      diag.fetchOk = response.ok;
      if (!response.ok) {
        diag.outcome = `fetch-not-ok-${response.status}`;
        diag.error = await refusalReason(response);
        if (diag.error === "neural_voice_not_configured") this.notConfigured = true;
        recordDiagnostic(diag);
        if (stale()) return cancelled();
        return { spoken: false, reason: "provider-unavailable" };
      }
      const blob = await response.blob();
      if (stale()) return cancelled();
      diag.blobSize = blob.size;
      await this.wakeContext();
      if (stale()) return cancelled();
      if (this.audioCtx) diag.audioCtxState = this.audioCtx.state;
      // Web Audio when unlocked: no per-play gesture needed. Otherwise the
      // <audio> element path, which the autoplay policy may reject outside
      // a user gesture (hands-free mode) — the composite then falls through
      // to the browser voice.
      if (this.audioCtx && this.audioCtx.state === "running") {
        diag.playbackPath = "web-audio";
        const progress: WebAudioProgress = { stage: "decoding", failure: null };
        const began = Date.now();
        const outcome = await this.speakViaWebAudio(blob, request, events, stale, progress);
        if (this.audioCtx) diag.audioCtxState = this.audioCtx.state;
        // Stopped from outside: Finish, Pause, a newer turn, or the lesson's own
        // time limit. Not a fault in the audio, and not to be reported as one.
        if (!outcome.spoken && stale()) {
          diag.error = `stopped while ${progress.stage}, after ${Date.now() - began} ms`;
          return cancelled();
        }
        if (outcome.spoken) {
          diag.outcome = "web-audio-spoken";
          recordDiagnostic(diag);
          return outcome;
        }
        // The same audio, the other way of playing it, before giving the line to
        // the phone's own voice: on an iPhone that one can mute the microphone.
        diag.error = progress.failure;
        diag.playbackPath = "element";
        const retried = await this.speakViaElement(blob, request, events, stale);
        if (!retried.spoken && stale()) return cancelled();
        diag.outcome = retried.spoken ? "element-spoken-after-web-audio-failed" : "web-audio-and-element-failed";
        recordDiagnostic(diag);
        return retried;
      }
      diag.playbackPath = "element";
      const outcome = await this.speakViaElement(blob, request, events, stale);
      if (!outcome.spoken && stale()) return cancelled();
      diag.outcome = outcome.spoken ? "element-spoken" : `element-failed-${outcome.reason ?? "unknown"}`;
      recordDiagnostic(diag);
      return outcome;
    } catch (e) {
      if (stale()) return cancelled();
      diag.outcome = "exception";
      diag.error = e instanceof Error ? e.message : String(e);
      recordDiagnostic(diag);
      return { spoken: false, reason: "provider-unavailable" };
    } finally {
      external?.removeEventListener("abort", onExternalAbort);
      if (this.inflight === controller) this.inflight = null;
    }
  }

  /** Give an audio graph the phone has put to sleep a moment to start again. */
  private async wakeContext(): Promise<void> {
    const ctx = this.audioCtx;
    if (!ctx || ctx.state === "running") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise((resolve) => { timer = setTimeout(resolve, WEB_AUDIO_WAKE_MS); }),
      ]);
    } catch { /* the <audio> element path is next */ } finally {
      clearTimeout(timer);
    }
  }

  private speakViaWebAudio(
    blob: Blob,
    request: CoachSpeechRequest,
    events: CoachSpeechEvents | undefined,
    stale: () => boolean,
    progress: WebAudioProgress,
  ): Promise<CoachSpeechOutcome> {
    const ctx = this.audioCtx;
    if (!ctx || stale()) return Promise.resolve({ spoken: false, reason: "provider-unavailable" });
    return new Promise<CoachSpeechOutcome>((resolve) => {
      this.pending.add(resolve);
      let watch: ReturnType<typeof setInterval> | undefined;
      const settle = (outcome: CoachSpeechOutcome) => {
        clearInterval(watch);
        if (!this.pending.delete(resolve)) return;
        this.pending.clear();
        if (this.webSource) {
          try {
            this.webSource.onended = null;
          } catch {
            /* already torn down */
          }
          this.webSource = null;
        }
        resolve(outcome);
      };
      void (async () => {
        try {
          const arrayBuffer = await blob.arrayBuffer();
          const audioBuffer = await decodeAudio(ctx, arrayBuffer);
          if (!this.pending.has(resolve)) return;
          // Checked before start, not after: a decode that finishes after the
          // plan was superseded must not begin sounding at all.
          if (stale()) {
            settle({ spoken: false, reason: "provider-unavailable" });
            return;
          }
          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(ctx.destination);
          this.webSource = source;
          source.onended = () => {
            events?.onUtteranceEnd?.("end");
            settle({ spoken: true, voiceLang: request.language });
          };
          source.start();
          progress.stage = "playing";
          // A phone can stop the graph under a sentence, and then `onended`
          // never comes. The graph's own clock says whether it is playing.
          const startedAt = ctx.currentTime;
          let last = startedAt;
          let stoodStillMs = 0;
          watch = setInterval(() => {
            if (!this.pending.has(resolve)) { clearInterval(watch); return; }
            const now = ctx.currentTime;
            if (typeof now !== "number" || typeof audioBuffer.duration !== "number") return;
            stoodStillMs = now > last ? 0 : stoodStillMs + WEB_AUDIO_WATCH_MS;
            last = now;
            const played = now - startedAt;
            const finished = played >= audioBuffer.duration + WEB_AUDIO_END_GRACE_S;
            if (stoodStillMs > 0 && ctx.state !== "running") void Promise.resolve(ctx.resume()).catch(() => {});
            if (!finished && stoodStillMs < WEB_AUDIO_STALL_MS) return;
            source.onended = null;
            try { source.stop(); } catch { /* already stopped */ }
            // Mostly heard: repeating the sentence from its start is worse.
            if (finished || played >= audioBuffer.duration / 2) {
              events?.onUtteranceEnd?.("end");
              settle({ spoken: true, voiceLang: request.language });
              return;
            }
            progress.failure = `web audio stood still (${ctx.state})`;
            settle({ spoken: false, reason: "provider-unavailable" });
          }, WEB_AUDIO_WATCH_MS);
        } catch (error) {
          progress.failure = `web audio failed while ${progress.stage}: ${error instanceof Error ? error.name : "unknown"}`;
          settle({ spoken: false, reason: "provider-unavailable" });
        }
      })();
    });
  }

  private speakViaElement(
    blob: Blob,
    request: CoachSpeechRequest,
    events: CoachSpeechEvents | undefined,
    stale: () => boolean,
  ): Promise<CoachSpeechOutcome> {
    if (stale()) return Promise.resolve({ spoken: false, reason: "provider-unavailable" });
    const audio = this.createAudio();
    const url = URL.createObjectURL(blob);
    this.current = audio;
    return new Promise<CoachSpeechOutcome>((resolve) => {
      this.pending.add(resolve);
      const settle = (outcome: CoachSpeechOutcome) => {
        if (!this.pending.delete(resolve)) return;
        this.pending.clear();
        URL.revokeObjectURL(url);
        if (this.current === audio) this.current = null;
        resolve(outcome);
      };
      audio.onended = () => {
        events?.onUtteranceEnd?.("end");
        settle({ spoken: true, voiceLang: request.language });
      };
      audio.onerror = () => {
        events?.onUtteranceEnd?.("error");
        settle({ spoken: false, reason: "provider-unavailable" });
      };
      audio.src = url;
      void Promise.resolve(audio.play()).catch(() => {
        events?.onUtteranceEnd?.("error");
        settle({ spoken: false, reason: "provider-unavailable" });
      });
    });
  }

  cancel(): void {
    this.generation += 1;
    const inflight = this.inflight;
    this.inflight = null;
    try {
      inflight?.abort();
    } catch { /* already aborted */ }
    this.pending.forEach((resolve) => resolve({ spoken: false, reason: "provider-unavailable" }));
    this.pending.clear();
    try {
      this.webSource?.stop();
    } catch {
      /* already stopped */
    }
    this.webSource = null;
    try {
      this.current?.pause();
    } catch { /* already torn down */ }
    this.current = null;
  }
}

export type CoachSpeechCapabilities = {
  language: SupportedLanguageCode;
  browser: { available: boolean; bestVoiceName: string | null };
  neural: { configured: boolean };
};

/**
 * What each teaching language can be spoken with right now. For settings UI,
 * diagnostics, and docs — a Pashto learner sees plainly that the browser has
 * no Pashto voice, rather than discovering it mid-lesson.
 */
export function detectCoachSpeechCapabilities(
  synthesis: SpeechLike | null | undefined,
  neuralConfig: NeuralCoachSpeechConfig,
  languages: readonly SupportedLanguageCode[],
): CoachSpeechCapabilities[] {
  const voices = synthesis?.getVoices() ?? [];
  const neural = new ServerNeuralCoachSpeechProvider(neuralConfig);
  return languages.map((language) => {
    const ranked = rankCoachVoices(voices, language);
    return {
      language,
      browser: { available: ranked.length > 0, bestVoiceName: ranked[0]?.name ?? null },
      neural: { configured: neural.canSpeak(language) },
    };
  });
}

export type CompositeCoachSpeechOptions = {
  synthesis?: SpeechLike | null;
  neural?: NeuralCoachSpeechConfig;
  /** Resolves speakable keys for the browser provider. Required to speak. */
  resolveText?: CoachSpeechTextResolver;
  /** Override order for tests; default is neural-then-browser. */
  providers?: CoachSpeechProvider[];
};

/**
 * The provider the lesson speaks through: neural voice when one is
 * configured for the language, the browser's voice next, and on-screen text
 * when neither can speak it. Order matters — a configured natural voice
 * should win over the robotic fallback — but availability always wins over
 * order: a provider that reports it cannot speak the language is skipped,
 * never substituted with a nearby language.
 */
export function createCoachSpeechProvider(options: CompositeCoachSpeechOptions = {}): CoachSpeechProvider {
  const providers: CoachSpeechProvider[] = options.providers ?? [
    new ServerNeuralCoachSpeechProvider(options.neural ?? { enabled: false }),
    new BrowserCoachSpeechProvider({ synthesis: options.synthesis, resolveText: options.resolveText }),
  ];
  /**
   * Bumped by `cancel()`. A speak cancelled mid-attempt does not fall through
   * to the next provider: the neural voice reports a cancelled fetch as
   * not-spoken, and without this the browser voice would then read the
   * superseded sentence aloud under the re-opened microphone.
   */
  let generation = 0;
  return {
    id: "composite",
    async canSpeak(language: SupportedLanguageCode): Promise<boolean> {
      for (const provider of providers) {
        if (await provider.canSpeak(language)) return true;
      }
      return false;
    },
    async speak(request: CoachSpeechRequest, events?: CoachSpeechEvents): Promise<CoachSpeechOutcome> {
      const started = generation;
      const stale = () => started !== generation || events?.signal?.aborted === true;
      for (const provider of providers) {
        if (stale()) break;
        if (!(await provider.canSpeak(request.language))) continue;
        if (stale()) break;
        events?.onProviderAttempt?.(provider.id);
        const outcome = await provider.speak(request, events);
        if (stale()) return outcome.spoken ? outcome : { spoken: false, reason: "provider-unavailable" };
        // A provider that claimed availability but failed at speak time
        // (network blip, voice vanished) yields to the next one — except a
        // refusal, which is a policy decision, not an outage.
        if (outcome.spoken || outcome.reason === "not-speakable" || outcome.reason === "muted") return outcome;
      }
      if (stale()) return { spoken: false, reason: "provider-unavailable" };
      return { spoken: false, reason: "no-voice" };
    },
    cancel(): void {
      generation += 1;
      for (const provider of providers) {
        try {
          provider.cancel();
        } catch { /* one provider's teardown must not trap the others */ }
      }
    },
    releaseAudio(): void {
      for (const provider of providers) {
        try {
          provider.releaseAudio?.();
        } catch { /* one provider must not trap the others */ }
      }
    },
    unlockAudio(): void {
      for (const provider of providers) {
        try {
          provider.unlockAudio?.();
        } catch { /* one provider's unlock must not trap the others */ }
      }
    },
  };
}
