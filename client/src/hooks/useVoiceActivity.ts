/**
 * The Web Audio half of voice-activity detection.
 *
 * Everything that decides anything lives in `lib/voiceActivity.ts` as a pure
 * reducer. This hook is the plumbing around it: an `AudioContext`, an
 * `AnalyserNode` over the learner's stream, a frame timer, and a gate.
 *
 * Keeping the two apart is what makes turn boundaries testable. A test can feed
 * the reducer a second of silence at 50ms resolution and assert exactly when a
 * turn ends; no test can do that through a microphone, and the environment this
 * was written in has no microphone at all.
 *
 * **The gate is a safety device, not an optimisation.** While the app is
 * speaking or a reciter's recording is playing, the analyser is still attached
 * to the microphone and the room still contains that sound. Feeding those
 * frames to the detector would let the app's own audio start a learner turn.
 * So the gate stops frames from reaching the reducer entirely, and the caller
 * holds it closed for the whole of any playback.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  armVoiceActivity,
  createVoiceActivityState,
  disarmVoiceActivity,
  enterThreshold,
  frameLevel,
  observeAudioLevel,
  VOICE_ACTIVITY_DEFAULTS,
  type VoiceActivityConfig,
  type VoiceActivityEvent,
  type VoiceActivityPhase,
  type VoiceActivitySample,
  type VoiceActivityState,
} from "@/lib/voiceActivity";

type AudioContextConstructor = new () => AudioContext;

/** The constructor, under either of its two names, or null on a browser without it. */
export function audioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/** Whether local level analysis can run here at all. Decides the fallback. */
export function voiceActivitySupported(): boolean {
  return audioContextConstructor() !== null;
}

export type UseVoiceActivityInput = {
  /** Reported for every event the detector produces, in order. */
  onEvent: (event: VoiceActivityEvent, state: VoiceActivityState) => void;
};

export type VoiceActivityController = {
  supported: boolean;
  phase: VoiceActivityPhase;
  /** The last frame's level, for the level meter. Never a Quran judgement. */
  level: number;
  /** Attach to a stream. Safe to call repeatedly with the same stream. */
  attach: (stream: MediaStream) => boolean;
  /**
   * Start a turn under this configuration. `replay` feeds frames already
   * measured (by `awaitQuiet`) to the new turn first, in order.
   */
  arm: (config?: VoiceActivityConfig, replay?: VoiceActivitySample[]) => void;
  /** End collection without producing an event. */
  disarm: () => void;
  /** True stops frames reaching the detector; false lets them through. */
  setGated: (gated: boolean) => void;
  /** Release the context and the analyser. */
  release: () => void;
  /**
   * Ask the audio graph to run again if it is not running. A phone stops it
   * when something else takes the audio session — its own speech voice, a
   * call — and never restarts it by itself.
   */
  wake: () => void;
  /**
   * Whether sound could reach the detector at all. Says nothing about what was
   * heard. `contextState` is null where the browser does not report one.
   * `flatMs` is how long this turn has been *exactly* zero: a quiet room is
   * never exactly zero, a disconnected microphone always is. Null where the
   * browser cannot measure that finely.
   */
  input: () => {
    contextState: string | null;
    flatMs: number | null;
    /** The loudest frame of this turn, and the level that counts as speech. */
    peak: number;
    needed: number;
  };
  /** The detector's current state, for a caller's own fail-closed checks. */
  snapshot: () => VoiceActivityState;
  /** The open microphone's own graph, for a second listener on it. Null when closed. */
  audioGraph: () => { context: AudioContext; source: AudioNode } | null;
  /**
   * Sample the room (never the detector) from the moment app playback ends
   * until the next `awaitQuiet` reads it: whether the app's sound was still
   * in the room right up to the microphone opening is what tells a playback
   * tail from a learner who starts on the first frame.
   */
  watchRoom: () => void;
  stopWatchingRoom: () => void;
  /**
   * Wait out the app's own echo before a turn is armed.
   *
   * Samples the analyser without feeding the detector. Only sound already in
   * progress on the first frame can be the app's own tail. Settles:
   *  - `"speech"` the moment a sound begins after a quiet gap (the learner
   *    starting, however short the word), or when the opening sound outlasts
   *    `echoMaxMs` or rises from its first frame like a spoken onset — with
   *    every frame from that onset, so arming with them loses none of it;
   *  - `"quiet"` once the level stays at or below the speech-on threshold a
   *    turn armed under `config` would use for `quietMs`: a fading opening
   *    tail is dropped;
   *  - `"cap"` after `capMs`, with every frame after the tail.
   * A cancelled wait never calls back.
   */
  awaitQuiet: (
    options: { config: VoiceActivityConfig; quietMs: number; echoMaxMs: number; capMs: number },
    onSettled: (settledBy: "quiet" | "speech" | "cap", replay: VoiceActivitySample[]) => void,
  ) => () => void;
};

export function useVoiceActivity(input: UseVoiceActivityInput): VoiceActivityController {
  const contextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const bufferRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stateRef = useRef<VoiceActivityState>(createVoiceActivityState());
  const gatedRef = useRef(true);
  const [phase, setPhase] = useState<VoiceActivityPhase>("idle");
  const [level, setLevel] = useState(0);

  // The callback outlives the render it was made in, so it is read through a
  // ref rather than captured — a stale listener would report a turn boundary to
  // a lesson that has moved on.
  const onEventRef = useRef(input.onEvent);
  onEventRef.current = input.onEvent;

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const floatBufferRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const flatSinceRef = useRef<number | null>(null);
  const flatMsRef = useRef<number | null>(null);
  const peakRef = useRef(0);
  /** Track how long the input has carried nothing at all, not even room noise. */
  const measureFlatness = useCallback((analyser: AnalyserNode) => {
    if (typeof analyser.getFloatTimeDomainData !== "function") return;
    const samples = floatBufferRef.current ?? (floatBufferRef.current = new Float32Array(analyser.fftSize));
    analyser.getFloatTimeDomainData(samples);
    if (samples.some((sample) => sample !== 0)) {
      flatSinceRef.current = null;
      flatMsRef.current = 0;
      return;
    }
    const at = now();
    flatSinceRef.current ??= at;
    flatMsRef.current = at - flatSinceRef.current;
  }, []);

  const sampleOnce = useCallback(() => {
    const analyser = analyserRef.current;
    const buffer = bufferRef.current;
    if (!analyser || !buffer) return;
    measureFlatness(analyser);
    analyser.getByteTimeDomainData(buffer);
    const measured = frameLevel(buffer);
    setLevel(measured);
    // Gated: the app is audible, so this frame is the app. It is measured for
    // the meter and then dropped, never fed to the detector.
    if (gatedRef.current) return;
    peakRef.current = Math.max(peakRef.current, measured);
    const step = observeAudioLevel(stateRef.current, { level: measured, atMs: now() });
    stateRef.current = step.state;
    if (step.state.phase !== phaseRef.current) {
      phaseRef.current = step.state.phase;
      setPhase(step.state.phase);
    }
    for (const event of step.events) onEventRef.current(event, step.state);
  }, [measureFlatness]);

  const phaseRef = useRef<VoiceActivityPhase>("idle");

  const startTimer = useCallback((frameMs: number) => {
    stopTimer();
    timerRef.current = setInterval(sampleOnce, Math.max(10, frameMs));
  }, [sampleOnce, stopTimer]);

  const wake = useCallback(() => {
    const context = contextRef.current;
    if (!context || context.state === "running") return;
    try {
      // Refused outside a press on some browsers; the caller checks again.
      void Promise.resolve(context.resume?.()).catch(() => {});
    } catch { /* closed by the browser */ }
  }, []);

  const readInput = useCallback(() => ({
    contextState: contextRef.current?.state ?? null,
    flatMs: flatMsRef.current,
    peak: peakRef.current,
    needed: enterThreshold(stateRef.current),
  }), []);

  const attach = useCallback((stream: MediaStream): boolean => {
    const Constructor = audioContextConstructor();
    if (!Constructor) return false;
    if (streamRef.current === stream && analyserRef.current) {
      wake();
      return true;
    }
    try {
      const context = contextRef.current ?? new Constructor();
      contextRef.current = context;
      // A context created before a gesture starts suspended.
      wake();
      sourceRef.current?.disconnect?.();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      // Enough smoothing that one plosive does not read as a turn, not so much
      // that the end of a phrase is smeared past the silence thresholds.
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);
      // Deliberately not connected to the destination: the learner must not
      // hear themselves through the app, which would be a feedback loop with a
      // speaker and a distraction with headphones.
      sourceRef.current = source;
      analyserRef.current = analyser;
      bufferRef.current = new Uint8Array(analyser.fftSize);
      streamRef.current = stream;
      return true;
    } catch {
      // A browser that has the constructor but refuses the graph falls back to
      // the manual path, exactly as one without the constructor does.
      return false;
    }
  }, [wake]);

  const arm = useCallback((config: VoiceActivityConfig = VOICE_ACTIVITY_DEFAULTS, replay: VoiceActivitySample[] = []) => {
    stateRef.current = armVoiceActivity(stateRef.current, config);
    flatSinceRef.current = null;
    flatMsRef.current = null;
    peakRef.current = 0;
    phaseRef.current = stateRef.current.phase;
    setPhase(stateRef.current.phase);
    for (const sample of replay) {
      // A finalising event during replay closes the turn; nothing after it
      // belongs to this one.
      if (stateRef.current.phase === "idle" || stateRef.current.phase === "ended") break;
      const step = observeAudioLevel(stateRef.current, sample);
      stateRef.current = step.state;
      if (step.state.phase !== phaseRef.current) {
        phaseRef.current = step.state.phase;
        setPhase(step.state.phase);
      }
      for (const event of step.events) onEventRef.current(event, step.state);
    }
    if (stateRef.current.phase === "idle" || stateRef.current.phase === "ended") return;
    startTimer(config.frameMs);
  }, [startTimer]);

  const disarm = useCallback(() => {
    stateRef.current = disarmVoiceActivity(stateRef.current);
    phaseRef.current = "idle";
    setPhase("idle");
    stopTimer();
  }, [stopTimer]);

  const setGated = useCallback((gated: boolean) => {
    gatedRef.current = gated;
  }, []);

  /** Recent room levels since app playback ended; newest last. */
  const roomRef = useRef<VoiceActivitySample[] | null>(null);
  const roomTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopWatchingRoom = useCallback(() => {
    if (roomTimerRef.current !== null) {
      clearInterval(roomTimerRef.current);
      roomTimerRef.current = null;
    }
    roomRef.current = null;
  }, []);
  const watchRoom = useCallback(() => {
    stopWatchingRoom();
    const frames: VoiceActivitySample[] = [];
    roomRef.current = frames;
    roomTimerRef.current = setInterval(() => {
      const analyser = analyserRef.current;
      const buffer = bufferRef.current;
      if (!analyser || !buffer) return;
      analyser.getByteTimeDomainData(buffer);
      frames.push({ level: frameLevel(buffer), atMs: now() });
      if (frames.length > ROOM_WATCH_FRAMES) frames.shift();
    }, Math.max(10, stateRef.current.config.frameMs));
  }, [stopWatchingRoom]);

  const release = useCallback(() => {
    stopTimer();
    // Room samples belong to the microphone being released. A quick restart
    // must never read them as the tail of playback from the old session.
    stopWatchingRoom();
    try {
      sourceRef.current?.disconnect?.();
      analyserRef.current?.disconnect?.();
    } catch { /* a context already closed by the browser */ }
    sourceRef.current = null;
    analyserRef.current = null;
    bufferRef.current = null;
    floatBufferRef.current = null;
    flatSinceRef.current = null;
    flatMsRef.current = null;
    streamRef.current = null;
    const context = contextRef.current;
    contextRef.current = null;
    // Closed rather than suspended: the session is over, and an open context
    // holds hardware the learner did not ask us to keep.
    try { void context?.close?.(); } catch { /* already closed */ }
    stateRef.current = createVoiceActivityState();
    phaseRef.current = "idle";
    setPhase("idle");
    setLevel(0);
  }, [stopTimer, stopWatchingRoom]);

  const snapshot = useCallback(() => stateRef.current, []);
  const audioGraph = useCallback(() => (
    contextRef.current && sourceRef.current ? { context: contextRef.current, source: sourceRef.current } : null
  ), []);


  const awaitQuiet = useCallback((
    options: { config: VoiceActivityConfig; quietMs: number; echoMaxMs: number; capMs: number },
    onSettled: (settledBy: "quiet" | "speech" | "cap", replay: VoiceActivitySample[]) => void,
  ) => {
    // The threshold the turn about to be armed would use, so "quiet" here
    // means exactly "would not be heard as speech there".
    const threshold = enterThreshold(armVoiceActivity(stateRef.current, options.config));
    const startedAt = now();
    const frames: VoiceActivitySample[] = [];
    // What the room did in the beat between playback ending and now. A tail
    // is the app's sound still going: loud right up to this moment. When the
    // room was measured quiet just before the microphone opened, nothing of
    // the app is left to trail in, so a sound on the very first frame is a
    // new onset — the learner — even at a steady level.
    const room = roomRef.current ?? [];
    stopWatchingRoom();
    const recent = room.filter((frame) => startedAt - frame.atMs <= ECHO_ONSET_GAP_MS + options.config.frameMs);
    const roomWentQuiet = recent.length >= 2 && recent.every((frame) => frame.level <= threshold);
    /**
     * The tail: sound already in progress when the microphone opened. Only
     * this can be the app's own audio — it was playing a moment ago. It is the
     * loud run that starts on the first frame, plus any flicker within
     * `onsetGapMs` of it.
     */
    let tailOpen = !roomWentQuiet;
    let tailEndsAt = -1;
    let tailLoudMs = 0;
    let tailFirstLevel: number | null = null;
    let tailPeakLevel = 0;
    let tailPeakIndex = -1;
    let lastLoudAt: number | null = null;
    let quietSince: number | null = null;
    let lastAt: number | null = null;
    let done = false;
    const onsetGapMs = ECHO_ONSET_GAP_MS;
    const finish = (settledBy: "quiet" | "speech" | "cap", replay: VoiceActivitySample[]) => {
      done = true;
      clearInterval(timer);
      onSettled(settledBy, replay);
    };
    /** Every frame from `index` on: what the detector would have seen. */
    const from = (index: number) => frames.slice(Math.max(0, index));
    const timer = setInterval(() => {
      if (done) return;
      const analyser = analyserRef.current;
      const buffer = bufferRef.current;
      const at = now();
      if (analyser && buffer) {
        analyser.getByteTimeDomainData(buffer);
        const measured = frameLevel(buffer);
        setLevel(measured);
        frames.push({ level: measured, atMs: at });
        const index = frames.length - 1;
        const gap = lastAt === null
          ? options.config.frameMs
          : Math.min(Math.max(at - lastAt, 0), options.config.maxFrameGapMs);
        lastAt = at;
        const loud = measured > threshold;

        if (loud) {
          quietSince = null;
          const continuesTail = tailOpen && (lastLoudAt === null ? index === 0 : at - lastLoudAt <= onsetGapMs);
          // (With the room measured quiet first, `tailOpen` is already false:
          // a first-frame sound goes straight to the learner branch below.)
          if (continuesTail) {
            if (tailFirstLevel === null) tailFirstLevel = measured;
            if (measured > tailPeakLevel) { tailPeakLevel = measured; tailPeakIndex = index; }
            tailLoudMs += gap;
            tailEndsAt = index;
            lastLoudAt = at;
            // Sound that outlasts any playback tail is the learner answering
            // the instant the microphone opened: nothing of it is lost.
            if (tailLoudMs >= options.echoMaxMs) { finish("speech", from(0)); return; }
            return;
          }
          // Sound that begins after a quiet moment is not the app's audio
          // still dying away: it is the learner starting — a short word
          // included. Every frame from its onset goes to the detector.
          tailOpen = false;
          finish("speech", from(index));
          return;
        }

        if (quietSince === null) quietSince = at;
        if (tailOpen && tailFirstLevel !== null && lastLoudAt !== null && at - lastLoudAt > onsetGapMs) {
          // The opening sound has ended. A playback tail is at its loudest on
          // the first frame and fades; a word the learner began right away
          // rises to its peak after its onset. A rising one is the learner.
          tailOpen = false;
          if (tailPeakIndex > 0 && tailPeakLevel >= tailFirstLevel * ECHO_ONSET_RISE_RATIO) {
            finish("speech", from(0));
            return;
          }
        } else if (tailOpen && tailFirstLevel === null) {
          // Quiet from the first frame: there is no tail to wait out.
          tailOpen = false;
        }
      }
      if (quietSince !== null && at - quietSince >= options.quietMs) {
        // The room is quiet: the tail, if there was one, is dropped.
        finish("quiet", []);
        return;
      }
      if (at - startedAt >= options.capMs) finish("cap", from(tailEndsAt + 1));
    }, Math.max(10, options.config.frameMs));
    return () => {
      if (done) return;
      done = true;
      clearInterval(timer);
    };
  }, [stopWatchingRoom]);

  useEffect(() => release, [release]);
  useEffect(() => stopWatchingRoom, [stopWatchingRoom]);

  return {
    supported: voiceActivitySupported(), phase, level, attach, arm, disarm, setGated, release, snapshot, audioGraph, awaitQuiet,
    watchRoom, stopWatchingRoom, wake, input: readInput,
  };
}

/**
 * Inside the echo drain: a loud frame within this long of the previous one
 * still belongs to the sound that was playing when the microphone opened; a
 * longer quiet gap means whatever follows is a new onset — the learner.
 */
export const ECHO_ONSET_GAP_MS = 100;
/**
 * A sound already in progress when the microphone opened is read as the
 * learner, not a tail, when it later rises to at least this multiple of its
 * first frame: a tail fades from its loudest; a word rises from its onset.
 */
export const ECHO_ONSET_RISE_RATIO = 1.5;
/** How many recent room frames are kept between playback ending and a turn. */
const ROOM_WATCH_FRAMES = 20;

function now(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}
