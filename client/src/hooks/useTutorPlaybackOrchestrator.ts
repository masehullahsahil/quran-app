/**
 * Performing one tutor turn: the teacher speaks, the reciter plays, the
 * microphone re-opens.
 *
 * `handsFreePlan.ts` decides what the sequence is, from the server's own
 * action. This runs it — in order, one step at a time, with the microphone held
 * closed for the whole of it, and re-opened in the scope the plan named once
 * the last step is done.
 *
 * ## Why the app cannot record itself
 *
 * Three separate things would have to fail at once for the learner's recorder
 * to capture the app's own audio:
 *
 *  1. before a step starts, `holdForPlayback` closes any open turn and *gates
 *     the detector* — frames are still sampled for the level meter and are
 *     dropped before they reach the turn logic;
 *  2. the audio state becomes `app-speaking` or `qari-playing`, and `listen()`
 *     refuses to open a turn in either;
 *  3. the microphone is only re-opened from the end of this sequence, after the
 *     last step has reported it finished, and after a short beat.
 *
 * A word recording that recorded itself would be handed to the server as the
 * learner's attempt at that word — and would pass. That is the worst failure
 * this feature could have, so it is guarded three times rather than once.
 *
 * ## Quran audio is never synthesised, structurally
 *
 * A `qari-word` step plays the URL `#51` supplied; a `qari-ayah` step plays the
 * reciter's file. A `coach` step passes a *locale key* to the coaching-voice
 * provider, which refuses any key outside its allowlist. There is no step type
 * that carries Arabic text to a synthesiser, so there is no code path from a
 * plan to a spoken Quran word.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createCoachSpeechProvider, type CoachSpeechProvider } from "@/lib/coachSpeechProvider";
import { HANDS_FREE_TIMING, type HandsFreePlan, type HandsFreeStep } from "@/lib/handsFreePlan";
import type { StringKey } from "@locales/index";
import type { SupportedLanguageCode } from "@shared/languages";

export type TutorPlaybackInput = {
  /** The plan to perform, or null. A plan whose key was performed is skipped. */
  plan: HandsFreePlan | null;
  language: SupportedLanguageCode;
  /** The learner turned the teacher's voice off. Sentences are still shown. */
  muted: boolean;
  /** The trusted recording of the word under correction (#51), or null. */
  wordAudioUrl: string | null;
  /** The selected reciter's ayah, or null. */
  ayahAudioUrl: string | null;
  /** Resolves a coaching key in the learner's language, with optional params. */
  translate: (key: StringKey, params?: Record<string, string | number>) => string;
  /** Close capture and gate the detector for the duration of a step. */
  holdForPlayback: (kind: "coach" | "qari") => void;
  /** The app has stopped being audible. */
  releasePlayback: () => void;
  /** Open the microphone in this scope. Called once, at the end. */
  listen: (scope: "word" | "ayah") => void;
  /** False stops the sequence dead — paused, stopped, or no session. */
  enabled: boolean;
  /**
   * Additive validation instrumentation. Ignored when unset; never changes
   * playback behavior. `tts.step` fires for a coach-voice step, `qari.step`
   * for a trusted-recording step, `mic.reopened` when the microphone opens.
   */
  onInstrument?: (kind: "tts.step" | "qari.step" | "mic.reopened", details: Record<string, unknown>) => void;
};

export type TutorPlaybackState = {
  /** The sentence on screen right now, if the teacher is saying one. */
  line: StringKey | null;
  /** Whether that sentence was actually spoken aloud, or only shown. */
  lineSpoken: boolean;
  /** The step being performed, for the accessible status line. */
  step: HandsFreeStep["kind"] | null;
  /** True while any step of a plan is running. */
  performing: boolean;
};

/**
 * How long after `speak()` the orchestrator waits before deciding a voice
 * that reports `speaking === false` is silent rather than slow to start.
 *
 * A named setting, not an inline number. Short enough that a swallowed
 * utterance does not hold the microphone closed while the learner is already
 * reciting; long enough for a real voice to have started. A platform that
 * does not report `speaking` at all is never judged by this — the backstop
 * below stays its only limit.
 */
export const SILENT_TTS_CHECK_MS = 400;

export function useTutorPlaybackOrchestrator(
  input: TutorPlaybackInput,
): TutorPlaybackState & { unlockAudio: () => void; releaseAudio: () => void } {
  const [state, setState] = useState<TutorPlaybackState>({ line: null, lineSpoken: false, step: null, performing: false });
  const performedRef = useRef<string | null>(null);
  /** Bumped by every new plan and by disabling, so an old run stops cleanly. */
  const runRef = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /**
   * The run whose sentence the provider is voicing right now, or null.
   *
   * A newer plan (or disabling) must silence it: the provider only cancels a
   * previous utterance when it is asked to speak again, so a plan with no
   * coach step — a quiet `listen`, a reciter-only step — would otherwise
   * re-open the microphone while the superseded sentence is still audible,
   * and the learner's next turn would begin with the app's own voice.
   * Tracked, rather than cancelling unconditionally, so Study's own coaching
   * voice is never cut off by a hands-free lesson that was not speaking.
   */
  const voicingRunRef = useRef<number | null>(null);
  /**
   * Aborts the coach-voice request of the run in flight. Handed to the
   * provider as `signal`, so a neural fetch, blob or decode that lands after
   * the plan was superseded, disabled or unmounted is discarded before any
   * audio starts — `cancel()` alone found nothing to stop while the fetch was
   * still pending, and the late audio then played into the open microphone.
   * Scoped to this lesson's own request: aborting it never touches another
   * caller's voice.
   */
  const speechAbortRef = useRef<AbortController | null>(null);
  const latest = useRef(input);
  latest.current = input;
  /**
   * The teacher's voice: neural when one is configured for the language, the
   * browser's synthesiser next, on-screen text when neither can speak it.
   * Created once; the browser provider resolves `window.speechSynthesis`
   * lazily at speak time, so tests and late platform initialisation work.
   * Key-only: the provider is handed the plan's key and resolves the sentence
   * itself through the lesson's `translate` — no text crosses this boundary,
   * so no Quran text ever can.
   */
  const providerRef = useRef<CoachSpeechProvider | null>(null);
  const provider = providerRef.current ?? (providerRef.current = createCoachSpeechProvider({
    resolveText: (key, params) => latest.current.translate(key, params),
    // Neural teacher voice: unconditional by design. When the server has no
    // Azure credential it answers 501 and the composite falls back to the
    // browser voice — no rebuild needed to switch deployments.
    neural: {
      enabled: true,
      endpoint: "/api/coach-speech",
      languages: ["en", "ps", "fa-AF", "ur", "ar"],
    },
  }));

  /**
   * Unlock the neural provider's audio on a user gesture. Call this from
   * the press that starts hands-free mode: the browser's autoplay policy
   * rejects `<audio>.play()` without user activation, and in hands-free
   * mode no click precedes the teacher's speech. Unlocking resumes the
   * provider's AudioContext, through which decoded speech plays without
   * per-play gestures.
   */
  const unlockAudio = useCallback(() => {
    try {
      providerRef.current?.unlockAudio?.();
    } catch {
      /* unlocking is best-effort; the <audio> fallback remains */
    }
  }, []);

  /** The lesson is over: close what `unlockAudio` opened. */
  const releaseAudio = useCallback(() => {
    try {
      providerRef.current?.releaseAudio?.();
    } catch { /* nothing was open */ }
  }, []);

  const stopAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.onended = null;
    audio.onerror = null;
    try { audio.pause(); } catch { /* an element already torn down */ }
  }, []);

  /** Stop anything a superseded run is still making audible. */
  const silenceSuperseded = useCallback(() => {
    stopAudio();
    const pendingSpeech = speechAbortRef.current;
    speechAbortRef.current = null;
    try {
      pendingSpeech?.abort();
    } catch { /* already aborted */ }
    if (voicingRunRef.current === null) return;
    voicingRunRef.current = null;
    try {
      providerRef.current?.cancel();
    } catch { /* a provider already torn down */ }
  }, [stopAudio]);

  /**
   * Play one trusted recording, resolving when it ends — or when it fails.
   *
   * A missing recording resolves rather than rejecting: the lesson continues
   * with the sentence the teacher already said, which is the honest fallback.
   * It is never replaced by a synthesised reading.
   *
   * Resolves true when playback actually started (the `play()` promise
   * settled), false on the give-up path where the recording never became
   * audible. Validation instrumentation uses the distinction: only an
   * actually-audible step is a playback interval for ECHO-01.
   */
  const playTrusted = useCallback((url: string, run: number) => new Promise<boolean>((resolve) => {
    // Checked before playback starts, not only after: a superseded run never
    // loads or plays its recording at all.
    if (runRef.current !== run) { resolve(false); return; }
    const audio = audioRef.current ?? new Audio();
    audioRef.current = audio;
    let settled = false;
    let started = false;
    // `let`, declared before `done`, because `done` can be called synchronously
    // from inside `play()` on a source that fails immediately — and a `const`
    // read from its own initialiser is a reference error, not a missed timer.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      try {
        audio.pause();
        // Abort any pending load as well: a play() that was still being
        // decided when the timeout fired must not start sounding under the
        // learner's open microphone a moment later.
        audio.removeAttribute("src");
        audio.load();
      } catch { /* the element is already torn down */ }
    };
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      audio.onended = null;
      audio.onerror = null;
      resolve(started);
    };
    // The timeout is a time-to-*start*, not a cap on the recording: once the
    // reciter is actually audible the step lasts as long as the recording.
    // Capping it instead would resolve the step while the element keeps
    // playing, and the microphone would re-open onto the recording — the
    // learner's next turn would then contain trusted audio as though they had
    // recited it. When the recording never starts, give up *and* stop the
    // element, so a late load cannot start playing under the open microphone.
    timer = setTimeout(() => { stop(); done(); }, HANDS_FREE_TIMING.playbackTimeoutMs);
    audio.onended = done;
    audio.onerror = done;
    audio.src = url;
    audio.currentTime = 0;
    const attempt = audio.play?.();
    if (attempt && typeof (attempt as Promise<void>).then === "function") {
      void (attempt as Promise<void>).then(
        () => {
          started = true;
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
        },
        done,
      );
    }
    // If `play()` returned nothing audible, the timeout stays armed and gives
    // up on schedule; nothing is playing, so there is nothing to stop.
    if (runRef.current !== run) { stop(); done(); }
  }), []);

  const speakLine = useCallback((key: StringKey, run: number) => new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let silentTimer: ReturnType<typeof setTimeout> | undefined;
    let utteranceEnd: "end" | "error" | null = null;
    const startedAt = Date.now();
    const instrument = (resolvedBy: string, spoken: boolean) => {
      latest.current.onInstrument?.("tts.step", {
        key,
        spoken,
        resolvedBy,
        audibleMs: Date.now() - startedAt,
      });
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      if (voicingRunRef.current === run) voicingRunRef.current = null;
      if (timer !== undefined) clearTimeout(timer);
      if (silentTimer !== undefined) clearTimeout(silentTimer);
      resolve();
    };
    const done = (resolvedBy: "onend" | "onerror" | "backstop" | "silent-immediate") => {
      if (settled) return;
      instrument(resolvedBy, true);
      settle();
    };
    const cancelVoice = () => {
      try {
        provider.cancel();
      } catch { /* a provider already torn down */ }
    };
    /** The sentence is shown, not spoken: it still gets its time on screen. */
    const showOnly = () => {
      setState((current) => ({ ...current, line: key, lineSpoken: false }));
      if (!settled) {
        timer = setTimeout(() => {
          if (settled) return;
          instrument("display", false);
          settle();
        }, HANDS_FREE_TIMING.coachDisplayMs);
      }
      if (runRef.current !== run) settle();
    };
    /** The provider is speaking: arm the backstop and the silent-voice check. */
    const awaitSpeech = () => {
      setState((current) => ({ ...current, line: key, lineSpoken: true }));
      // A spoken sentence resolves when the provider reports the utterance
      // finished, with the backstop below for a voice that never reports
      // finishing. The backstop cancels first: resolving the step is not the
      // same as stopping the voice, and an utterance that is still talking
      // when the microphone re-opens would be transcribed as the learner.
      if (!settled) timer = setTimeout(() => { cancelVoice(); done("backstop"); }, HANDS_FREE_TIMING.playbackTimeoutMs);
      // `{spoken: true}` is never treated as audible. iOS Safari sometimes
      // swallows an utterance silently — `speak()` returns, the synthesiser never
      // starts, `onend`/`onerror` never fire — and waiting the full backstop for
      // it holds the microphone closed while the UI already says "try once
      // more", inviting recitation into a closed mic and clipping the beginning
      // of the turn. If the platform reports it is not speaking shortly after
      // the call, resolve the step at once instead.
      //
      // The probe only understands the browser's speechSynthesis, so it is
      // armed per provider attempt (see onProviderAttempt below): the neural
      // voice fetches its audio over the network — always slower than this
      // probe — and probing it would cancel every neural utterance before it
      // begins, falling through to the robotic browser voice (or to silence
      // in a language the browser has no voice for).
      const armSilentCheck = () => {
        if (settled) return;
        if (silentTimer !== undefined) clearTimeout(silentTimer);
        silentTimer = setTimeout(() => {
          if (settled) return;
          const synthesis = typeof window !== "undefined" && "speechSynthesis" in window
            ? (window.speechSynthesis as unknown as { speaking?: unknown; pending?: unknown } | null)
            : null;
          if (synthesis?.speaking === false && synthesis?.pending !== true) {
            // Not speaking and nothing queued: silent, not slow. Cancel first
            // for the same reason as the backstop — a voice that starts late
            // must not sound under the re-opened microphone.
            cancelVoice();
            done("silent-immediate");
          }
          // Otherwise the voice is starting, still queueing, or the platform
          // does not report liveness at all: leave the backstop in place.
        }, SILENT_TTS_CHECK_MS);
      };
      if (runRef.current !== run) settle();
      if (settled) return;
      voicingRunRef.current = run;
      const controller = new AbortController();
      speechAbortRef.current = controller;
      void provider.speak(
        {
          messageKey: key,
          language: latest.current.language,
          muted: latest.current.muted,
        },
        {
          onUtteranceEnd: (reason) => {
            utteranceEnd = reason;
          },
          onProviderAttempt: (providerId) => {
            // The silence probe is only meaningful for the speechSynthesis
            // voice. "server-neural" fetches audio; "browser" speaks it.
            if (providerId === "browser") armSilentCheck();
          },
          signal: controller.signal,
        },
      ).then((outcome) => {
        if (speechAbortRef.current === controller) speechAbortRef.current = null;
        if (settled) return;
        // Superseded: a newer plan cancelled this voice. Its sentence is not
        // put back on screen over the newer turn.
        if (runRef.current !== run) { settle(); return; }
        if (!outcome.spoken) {
          // The provider claimed the language but failed at speak time — a
          // neural endpoint that errored, a voice that vanished between the
          // check and the call. Fall back to showing the sentence rather than
          // stalling the lesson on a voice that never comes.
          if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
          if (silentTimer !== undefined) { clearTimeout(silentTimer); silentTimer = undefined; }
          instrument("speak-failed", false);
          showOnly();
          return;
        }
        done(utteranceEnd === "error" ? "onerror" : "onend");
      });
    };
    // The provider answers `canSpeak` without I/O in practice, but the
    // interface allows async, so it is awaited. A provider that cannot speak
    // the learner's language is skipped before anything is queued — the
    // sentence is shown, never read in a language the learner did not choose.
    void (async () => {
      if (runRef.current !== run || settled) { settle(); return; }
      const speakable = !latest.current.muted && await provider.canSpeak(latest.current.language);
      if (runRef.current !== run || settled) { settle(); return; }
      if (speakable) awaitSpeech();
      else showOnly();
    })();
  }), []);

  useEffect(() => {
    const plan = input.plan;
    if (!input.enabled || !plan) {
      runRef.current += 1;
      silenceSuperseded();
      // Only when there is something to clear. Handing React a fresh object on
      // every render would re-render, re-run this effect, and never stop —
      // which is exactly what a paused session did before this guard, because
      // pausing disables the orchestrator while a plan is still on screen.
      setState((current) => (
        current.line === null && current.step === null && !current.performing && !current.lineSpoken
          ? current
          : { line: null, lineSpoken: false, step: null, performing: false }
      ));
      return;
    }
    // A re-render, a retry, or a duplicate handoff all name the same turn. It
    // is performed once.
    if (performedRef.current === plan.key) return;
    performedRef.current = plan.key;

    runRef.current += 1;
    // Whatever the previous turn was still saying or playing ends here, before
    // this turn can re-open the microphone.
    silenceSuperseded();
    const run = runRef.current;
    const cancelled = () => runRef.current !== run || !latest.current.enabled;

    void (async () => {
      setState({ line: null, lineSpoken: false, step: null, performing: plan.steps.length > 0 });
      for (const step of plan.steps) {
        if (cancelled()) return;
        if (step.kind === "coach") {
          latest.current.holdForPlayback("coach");
          setState((current) => ({ ...current, step: "coach", performing: true }));
          // A sentence carrying a Quran word is shown and not spoken; the plan
          // has already marked it, and the provider refuses it again.
          if (step.speak) {
            await speakLine(step.messageKey, run);
          } else {
            setState((current) => ({ ...current, line: step.messageKey, lineSpoken: false }));
            await wait(HANDS_FREE_TIMING.coachDisplayMs);
          }
          continue;
        }
        const url = step.kind === "qari-word" ? latest.current.wordAudioUrl : latest.current.ayahAudioUrl;
        if (!url) continue;
        latest.current.holdForPlayback("qari");
        setState((current) => ({ ...current, step: step.kind, performing: true }));
        const qariStartedAt = Date.now();
        const qariAudible = await playTrusted(url, run);
        // Validation instrumentation, mirroring the coach-voice `tts.step`:
        // the trusted-recording interval ECHO-01 needs. A step that never
        // became audible is not an interval — it is kept as a numeric trace
        // so a silent give-up cannot masquerade as playback.
        latest.current.onInstrument?.("qari.step", {
          kind: step.kind,
          audible: qariAudible,
          audibleMs: Date.now() - qariStartedAt,
        });
      }
      if (cancelled()) return;
      latest.current.releasePlayback();
      const playbackEndedAt = Date.now();
      setState((current) => ({ ...current, step: null, performing: false }));
      if (!plan.resume || plan.terminal) return;
      // The beat before the microphone opens. Without it the learner's turn
      // begins on the last syllable of the teacher's sentence.
      await wait(HANDS_FREE_TIMING.resumeDelayMs);
      if (cancelled()) return;
      latest.current.listen(plan.resume);
      // Validation instrumentation: the microphone actually re-opened, and how
      // long after playback ended. A gap here is where recitation gets lost.
      latest.current.onInstrument?.("mic.reopened", {
        scope: plan.resume,
        msSincePlaybackEnd: Date.now() - playbackEndedAt,
      });
    })();
  }, [input.plan, input.enabled, playTrusted, silenceSuperseded, speakLine]);

  useEffect(() => () => {
    runRef.current += 1;
    silenceSuperseded();
  }, [silenceSuperseded]);

  return { ...state, unlockAudio, releaseAudio };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
