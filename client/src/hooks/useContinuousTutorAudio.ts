/**
 * One microphone, held open for the whole lesson.
 *
 * The interaction this replaces was `Start → Done → Try again → Done`: the
 * learner operated a recorder, and every turn cost them two taps and a fresh
 * permission-shaped moment. What a teacher actually does is listen — once you
 * begin, they keep listening, and they speak when they have something to say.
 *
 * So this hook opens the microphone once and keeps the tracks for the whole
 * session, cutting individual `MediaRecorder` segments inside it. The learner
 * never presses record again.
 *
 * ## What it owns, and what it must not touch
 *
 * It owns: permission, the stream, the analyser gate, segment boundaries,
 * duplicate suppression, playback suspension, and cleanup. It owns nothing
 * about the Quran. It does not know which ayah is on screen, what word is being
 * corrected, or whether an attempt was any good; a finalised segment is handed
 * to the caller with the scope the tutor asked for, and that is the end of this
 * hook's involvement.
 *
 * ## A turn is an object, not a global
 *
 * Every turn carries its own recorder, its own chunk array, its own ids and its
 * own submit decision. The recorder's handlers close over *that* object, so a
 * `dataavailable` arriving late — after the turn was abandoned, after a new one
 * opened — lands in the array of the turn it belongs to and can never leak into
 * a later submission. There is no shared chunk buffer to get confused.
 *
 * ## Three ways a turn ends, and why they are not the same
 *
 *  1. **Silence.** The detector reports a sustained pause; the turn is
 *     submitted. The ordinary case.
 *  2. **The safety cap.** A microphone that never hears silence still has to
 *     stop. Submitted, because whatever was captured is a real attempt.
 *  3. **Server interruption.** The server has determined mid-ayah that a word
 *     was skipped, and says so while the learner is still speaking. Capture
 *     stops *at once*, without waiting for a pause — and the partial audio is
 *     **discarded**, not submitted. The server has already decided; sending it
 *     the same speech again for a second opinion would be asking a question
 *     that has been answered, and the two answers could disagree.
 *
 * ## Why closing is two steps
 *
 * `MediaRecorder.stop()` does not finish the recording synchronously. It
 * delivers one last `dataavailable` holding everything captured since the
 * previous slice, and only then fires `onstop`. Assembling the blob at the
 * moment of stopping therefore drops the tail of the turn: the final consonant
 * of an ayah, the end of `ٱلْعَـٰلَمِينَ`, or most of a one-word answer, which is
 * short enough to live almost entirely inside that last slice.
 *
 * So closing a turn *decides* whether it will be submitted and then waits. The
 * recorder's own `onstop` — or a timeout, if a recorder never reports —
 * assembles the blob and submits it if, and only if, that decision was yes.
 * Deciding and assembling are separate, which is what lets an interruption
 * stop capture instantly while the recorder finishes flushing into a turn
 * nobody will ever read.
 */
import type { ShadowCaptureEvent } from "@/shadow/shadowTap";
import { useCallback, useEffect, useRef, useState } from "react";
import { useVoiceActivity, voiceActivitySupported } from "./useVoiceActivity";
import { HANDS_FREE_TIMING } from "@/lib/handsFreePlan";
import { emitAttemptTrace, type AttemptTraceFn } from "@/lib/validationCapture";
import {
  canCapture,
  type MicrophoneFailure,
  type TutorAudioState,
} from "@/lib/tutorAudioState";
import {
  voiceActivityConfigFor,
  type VoiceActivityEvent,
  type VoiceActivitySample,
  type VoiceActivityState,
} from "@/lib/voiceActivity";

export type TutorTurnScope = "word" | "ayah";

/** Why a turn ended. Only the first three produce a recording to submit. */
export type TurnEndReason = "silence" | "max-turn" | "manual" | "interrupt" | "abandoned";

/** The MIME types the trusted routes accept. */
export type TurnMimeType = "audio/webm" | "audio/ogg" | "audio/wav" | "audio/mp4";

export type FinalisedTurn = {
  blob: Blob;
  mimeType: TurnMimeType;
  scope: TutorTurnScope;
  reason: Extract<TurnEndReason, "silence" | "max-turn" | "manual">;
  /** The id the server knows this turn by. Stable across retries. */
  turnId: string;
  captureStartedAtMs: number;
  captureEndedAtMs: number;
};

/**
 * Rolling audio, cut while the learner is still reciting.
 *
 * **Cumulative, not incremental.** A `MediaRecorder` timeslice after the first
 * carries no container header, so a lone fragment does not decode; and the
 * server's stability rule needs every canonical word before the target
 * accounted for, which needs the whole utterance so far. Each of these is a
 * complete, playable recording of the turn up to that moment.
 */
export type InterimTurnAudio = {
  blob: Blob;
  mimeType: TurnMimeType;
  scope: TutorTurnScope;
  turnId: string;
  captureStartedAtMs: number;
  captureEndedAtMs: number;
};

export type UseContinuousTutorAudioInput = {
  /**
   * A finalised learner recording, ready for the trusted route.
   *
   * Never called for an interrupted or abandoned turn: those produce no
   * attempt, by design.
   */
  onTurn: (turn: FinalisedTurn) => void;
  /**
   * Rolling audio while the learner is still going.
   *
   * Only ever called for an ayah-scoped turn: the live contract requires a
   * focused word attempt to be a completed turn, and a partial one would be
   * refused. Ignored entirely when the caller supplies no handler, which is
   * what happens when no live stream is open.
   */
  onInterim?: (chunk: InterimTurnAudio) => void;
  /** The learner has been armed and quiet for a long time. */
  onIdle?: () => void;
  /** The microphone could not be used. The caller falls back to manual Study. */
  onUnavailable?: (failure: MicrophoneFailure) => void;
  /**
   * Additive validation tracing: a turn opened, a turn closed, and why a
   * closed turn produced nothing to submit. Identifiers and enums only.
   * Never changes capture behavior.
   */
  onAttemptTrace?: AttemptTraceFn;
  /**
   * Additive validation instrumentation at the capture's real lifecycle
   * points: the detector confirming speech (`vad.turnOpened`), the detector
   * ending a turn (`vad.turnEnded`), and the recorder settling a closed turn
   * (`capture.turnSettled`). Numbers and enums only, keyed by the turn ID.
   * Unset outside a staff validation run; never changes capture behavior.
   */
  onInstrument?: CaptureInstrumentFn;
  /**
   * The staff-only shadow listener's view of the same microphone: a turn
   * opened, the app's echo has cleared, a turn closed. Unset for learners.
   * Nothing comes back from it, and it never changes capture behavior.
   */
  onShadowCapture?: (event: ShadowCaptureEvent) => void;
};

export type CaptureInstrumentKind = "vad.turnOpened" | "vad.turnEnded" | "capture.turnSettled";
export type CaptureInstrumentFn = (
  kind: CaptureInstrumentKind,
  details: Record<string, unknown>,
  ids: { attemptId: string },
) => void;

/** How a closed turn's recorder finished. */
type SettledBy = "recorder-stop" | "flush-timeout" | "recorder-error" | "recorder-inactive";

export type ContinuousTutorAudio = {
  /** Whether a hands-free session could run in this browser at all. */
  supported: boolean;
  /** True between `start` and `stop`. */
  active: boolean;
  state: TutorAudioState;
  failure: MicrophoneFailure | null;
  /** The scope of the turn currently open, or null. */
  scope: TutorTurnScope | null;
  /** The id of the turn currently open, or null. */
  turnId: string | null;
  /** The last measured input level, for the meter. Not a Quran signal. */
  level: number;
  /** Ask for the microphone and hold it. Resolves false on any failure. */
  start: () => Promise<boolean>;
  /** Open a turn in this scope. Ignored while the app is audible or checking. */
  listen: (scope: TutorTurnScope) => void;
  /** End the open turn and submit it, as a manual fallback control would. */
  finish: () => void;
  /**
   * Server authority: stop collecting now, discard the partial turn.
   *
   * Not a silence event and not overridable by one — a detector still reporting
   * "speaking" cannot undo this, because the turn has already been taken and
   * marked never-submit before the recorder has even finished flushing.
   *
   * Returns whether a turn was open to close (diagnostics only).
   */
  interrupt: () => boolean;
  /** The app is about to be audible. Capture stops; nothing is submitted. */
  holdForPlayback: (kind: "coach" | "qari") => void;
  /** The app has stopped being audible. Capture does not resume by itself. */
  releasePlayback: () => void;
  /**
   * Page audio — a reciter or word recording the learner started from the
   * page — is (true) or is no longer (false) playing. While it plays, no turn
   * is open and none may open, whatever else releases playback: the Quran
   * recording in the room must never be captured as the learner's recitation.
   */
  setPageAudio: (playing: boolean) => void;
  /** An attempt is with the server. Blocks a new turn until it is not. */
  setChecking: (checking: boolean) => void;
  /** How often to cut rolling audio, as the server set it for this learner. */
  setInterimPace: (intervalMs: number) => void;
  /** The learner stepped away. The lesson's place is not this hook's business. */
  pause: () => void;
  /** Back from a pause. Does not itself open a turn — the tutor decides that. */
  resume: () => void;
  /** End the session and release the microphone. */
  stop: () => void;
  /** Paused because no microphone the browser gave carried any sound. */
  cannotHear: boolean;
  /** What the microphone is doing right now, for the on-screen diagnostic. */
  inputDiagnostic: () => MicrophoneDiagnostic;
  /** The lesson is gone. Capture stops and nothing resumes. */
  markSessionLost: () => void;
};

/** Device state only: nothing about what was said, and nothing leaves the page. */
export type MicrophoneDiagnostic = {
  /** The audio graph the level is measured on, or null before a session. */
  contextState: string | null;
  track: "live" | "muted" | "ended" | "none";
  /** How long the open turn has carried no signal at all; null when unknown. */
  flatMs: number | null;
  /** The loudest moment of the turn, and the level that counts as speech. */
  peak: number;
  needed: number;
  /** What the page believes it is doing, and the turn it has open. */
  state: TutorAudioState;
  turn: TutorTurnScope | null;
  /** How many times the microphone has been asked for again. */
  reopened: number;
  /** Why it was asked for the last time. */
  lastFault: InputFault | null;
  /** Whether this microphone has carried any sound since it was asked for. */
  carriedSound: boolean;
};

/** Why the microphone cannot hear, whatever the screen says. */
export type InputFault = "track-ended" | "track-muted" | "context-stopped" | "no-signal";

/** Times in a row the microphone may be asked for again before the learner is. */
const MAX_INPUT_REOPENS = 3;
/** A microphone that has carried sound for this long clears that count. */
const INPUT_STEADY_MS = 2_000;
/**
 * Before each request after the first. Asked for the instant it was let go, a
 * phone can hand back the same dead microphone.
 */
const REOPEN_PAUSE_MS = 500;

function trackOf(stream: MediaStream | null): MediaStreamTrack | null {
  return stream?.getTracks?.()[0] ?? null;
}

const MIME_CANDIDATES: TurnMimeType[] = ["audio/webm", "audio/ogg", "audio/mp4"];

function preferredMimeType(): TurnMimeType | undefined {
  const recorder = typeof window !== "undefined" ? window.MediaRecorder : undefined;
  if (!recorder?.isTypeSupported) return undefined;
  return MIME_CANDIDATES.find((type) => recorder.isTypeSupported(type));
}

/** Whatever the recorder actually produced, narrowed to what the routes take. */
function turnMimeType(recorded: string | undefined): TurnMimeType {
  const base = (recorded ?? "").split(";")[0].trim();
  return (MIME_CANDIDATES as string[]).includes(base) || base === "audio/wav"
    ? (base as TurnMimeType)
    : "audio/webm";
}

function newTurnId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `turn-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** States page audio may take over; paused, lost and idle sessions keep theirs. */
function canHoldForPage(state: TutorAudioState): boolean {
  return state === "waiting" || state === "learner-listening" || state === "learner-speaking" || state === "app-speaking";
}

export function continuousAudioSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  return Boolean(navigator.mediaDevices?.getUserMedia) && typeof window.MediaRecorder === "function" && voiceActivitySupported();
}

/**
 * Everything about one turn, including the recorder that is filling it.
 *
 * The recorder's handlers close over this object. That is the whole defence
 * against a late event from a previous recorder reaching a later turn: there is
 * no shared array for it to land in.
 */
type OpenTurn = {
  id: number;
  turnId: string;
  scope: TutorTurnScope;
  startedAtMs: number;
  endedAtMs: number | null;
  recorder: MediaRecorder | null;
  chunks: Blob[];
  /** Null while the turn is open; set once by `closeTurn` and never again. */
  submit: boolean | null;
  /** Why it closed. Only meaningful once `submit` is set. */
  endReason: TurnEndReason;
  /** True once assembled, so `onstop` and the flush timeout cannot both run. */
  settled: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  /** True once the detector was armed for this turn (after any echo drain). */
  armed: boolean;
  /** Cancels a pending post-playback echo drain, or null. */
  cancelDrain: (() => void) | null;
};

export function useContinuousTutorAudio(input: UseContinuousTutorAudioInput): ContinuousTutorAudio {
  const [state, setState] = useState<TutorAudioState>("idle");
  const [failure, setFailure] = useState<MicrophoneFailure | null>(null);
  const [scope, setScope] = useState<TutorTurnScope | null>(null);
  const [turnId, setTurnId] = useState<string | null>(null);
  const [active, setActive] = useState(false);
  const [cannotHear, setCannotHear] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const turnCounterRef = useRef(0);
  const openTurnRef = useRef<OpenTurn | null>(null);
  const interimTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const interimPaceRef = useRef<number>(HANDS_FREE_TIMING.interimChunkMs);
  const stateRef = useRef<TutorAudioState>("idle");
  const activeRef = useRef(false);
  const checkingRef = useRef(false);
  /** When the app last stopped being audible, for the post-playback drain. */
  const playbackEndedAtRef = useRef<number | null>(null);
  /** True while page audio the orchestrator does not own is playing. */
  const pageAudioRef = useRef(false);
  /**
   * The orchestrator's own hold, between `holdForPlayback` and
   * `releasePlayback`. Page audio and the orchestrator can overlap in either
   * order; the room is quiet only once *both* have let go, so capture resumes
   * only then.
   */
  const orchestratorHoldRef = useRef<"coach" | "qari" | null>(null);

  /** The scope a turn was asked for while the microphone could not hear. */
  const pendingScopeRef = useRef<TutorTurnScope | null>(null);
  const inputTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** How long the microphone has been unable to hear while a turn wants it. */
  const deafMsRef = useRef(0);
  /** Reopens since the microphone last worked. */
  const reopensRef = useRef(0);
  /** How long an open turn has been on a working microphone. */
  const hearingMsRef = useRef(0);
  /** Replaced for being flat, and the learner not heard since. */
  const flatReopenedRef = useRef(false);
  /**
   * The learner was heard on both sides of a long flat stretch: this device
   * sends nothing at all when the room is quiet, so flat alone is not a fault
   * here until it has gone on far longer.
   */
  const flatIsQuietRef = useRef(false);
  /** This microphone carried sound and has been flat for a while since. */
  const wentFlatRef = useRef(false);
  /** Whether this microphone has carried anything at all since it was asked for. */
  const signalSeenRef = useRef(false);
  /** Given up on: the learner's next press asks for the microphone afresh. */
  const givenUpRef = useRef(false);
  const reopeningRef = useRef(false);
  /** Bumped when the microphone is let go, so a late grant is handed back. */
  const microphoneRunRef = useRef(0);
  const diagnosticRef = useRef<{ reopened: number; lastFault: InputFault | null }>({ reopened: 0, lastFault: null });

  const callbacks = useRef(input);
  callbacks.current = input;

  const applyState = useCallback((next: TutorAudioState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  /** Validation instrumentation: a no-op when unset, and never throws. */
  const instrument = useCallback((kind: CaptureInstrumentKind, details: Record<string, unknown>, attemptId: string) => {
    const fn = callbacks.current.onInstrument;
    if (!fn) return;
    try {
      fn(kind, details, { attemptId });
    } catch {
      /* observation only */
    }
  }, []);

  const stopInterimTimer = useCallback(() => {
    if (interimTimerRef.current !== null) {
      clearInterval(interimTimerRef.current);
      interimTimerRef.current = null;
    }
  }, []);

  /**
   * Assemble a closed turn and hand it on, if it was one to hand on.
   *
   * Runs from the recorder's `onstop`, or from the flush timeout when a
   * recorder never reports. Either way it runs once: `settled` is the guard,
   * and an abandoned turn assembles nothing at all.
   */
  const settleTurn = useCallback((turn: OpenTurn, settledBy: SettledBy) => {
    if (turn.settled) return;
    turn.settled = true;
    if (turn.flushTimer !== null) {
      clearTimeout(turn.flushTimer);
      turn.flushTimer = null;
    }
    if (callbacks.current.onInstrument) {
      // What the recorder actually produced: sizes and counts, never bytes.
      const settledAtMs = Date.now();
      instrument("capture.turnSettled", {
        scope: turn.scope,
        endReason: turn.endReason,
        settledBy,
        submitted: turn.submit === true,
        bytes: turn.chunks.reduce((total, chunk) => total + (chunk.size || 0), 0),
        chunkCount: turn.chunks.length,
        mimeType: turnMimeType(turn.chunks[0]?.type || turn.recorder?.mimeType),
        durationMs: Math.max(0, (turn.endedAtMs ?? settledAtMs) - turn.startedAtMs),
        flushMs: turn.endedAtMs === null ? undefined : Math.max(0, settledAtMs - turn.endedAtMs),
      }, turn.turnId);
    }
    // The decision was made when the turn closed and cannot be revisited here.
    // An interrupted or abandoned turn has a recorder that is still flushing
    // into `turn.chunks`; those blobs are simply never read.
    if (turn.submit !== true) return;

    const mimeType = turnMimeType(turn.chunks[0]?.type || turn.recorder?.mimeType);
    const blob = new Blob(turn.chunks, { type: mimeType });
    callbacks.current.onTurn({
      blob,
      mimeType,
      scope: turn.scope,
      reason: turn.endReason as FinalisedTurn["reason"],
      turnId: turn.turnId,
      captureStartedAtMs: turn.startedAtMs,
      captureEndedAtMs: turn.endedAtMs ?? Date.now(),
    });
  }, [instrument]);

  /**
   * Close the open turn.
   *
   * The one place a turn ends, whatever ended it. The open turn is taken and
   * the ref cleared in a single step, so every duplicate — a recorder firing
   * `onstop` twice, a detector reporting silence after an interrupt already
   * closed the turn, a caller stopping a turn that has ended — arrives second
   * and finds nothing to close.
   *
   * It decides; it does not assemble. See `settleTurn`.
   */
  const closeTurn = useCallback((reason: TurnEndReason): boolean => {
    const turn = openTurnRef.current;
    if (!turn) return false;
    openTurnRef.current = null;
    turn.cancelDrain?.();
    turn.cancelDrain = null;
    stopInterimTimer();
    // Read before disarming: a manual close is only an attempt if the
    // detector actually heard the learner in this turn.
    const heard = turn.armed ? vadRef.current?.snapshot() : null;
    const learnerSpoke = Boolean(heard && heard.announced.speechStarted && heard.voicedMs >= heard.config.minSpeechMs);
    vadRef.current?.disarm();
    setScope(null);
    setTurnId(null);

    turn.endedAtMs = Date.now();
    // A turn with no learner speech is never submitted, however it ended:
    // silence and the cap already require speech in the detector, and a
    // manual close is held to the same rule here. An empty or app-only
    // recording is not an attempt and must never come back as "uncertain".
    const effective: TurnEndReason = reason === "manual" && !learnerSpoke ? "abandoned" : reason;
    turn.endReason = effective;
    turn.submit = effective === "silence" || effective === "max-turn" || effective === "manual";
    callbacks.current.onShadowCapture?.({ type: "turn-closed", turnId: turn.turnId, submitted: turn.submit });
    emitAttemptTrace(callbacks.current.onAttemptTrace, {
      stage: "capture.finalized",
      path: "final",
      attemptId: turn.turnId,
      correlationId: null,
      details: { scope: turn.scope, endReason: reason, durationMs: Math.max(0, turn.endedAtMs - turn.startedAtMs) },
    });
    if (!turn.submit) {
      emitAttemptTrace(callbacks.current.onAttemptTrace, {
        stage: "submission.skipped",
        path: "final",
        attemptId: turn.turnId,
        correlationId: null,
        details: { scope: turn.scope, skipReason: reason === "interrupt" ? "capture-interrupted" : "capture-abandoned" },
      });
    }

    const recorder = turn.recorder;
    if (!recorder || recorder.state === "inactive") {
      // Nothing more is coming. Safe to assemble now.
      settleTurn(turn, "recorder-inactive");
      return true;
    }

    if (turn.submit) {
      // Show the learner that their turn is with the teacher straight away,
      // rather than after the recorder has finished flushing.
      applyState("checking");
      checkingRef.current = true;
      // The recorder still owes us one `dataavailable` with the tail of the
      // recitation. `onstop` assembles once it arrives; this is the cap for a
      // recorder that never gets there.
      turn.flushTimer = setTimeout(() => settleTurn(turn, "flush-timeout"), HANDS_FREE_TIMING.recorderFlushMs);
    }

    try {
      recorder.stop();
    } catch {
      // A recorder the browser already closed. Whatever it gave us is what
      // there is.
      settleTurn(turn, "recorder-error");
    }
    return true;
  }, [applyState, settleTurn, stopInterimTimer]);

  /**
   * The detector's report, turned into either a timing event or a turn end.
   *
   * Note what is *not* here: any reading of what the learner said. A turn ends
   * because of silence and duration, and what it contained is the server's to
   * assess.
   */
  const handleVoiceEvent = useCallback((event: VoiceActivityEvent, vadState: VoiceActivityState) => {
    // A frame that arrives after the turn closed — the timer had one more tick
    // in flight when the server interrupted — changes nothing.
    const openTurn = openTurnRef.current;
    if (!openTurn) return;
    if (!canCapture(stateRef.current)) return;

    switch (event) {
      case "speech-started":
        // Heard. Whatever was wrong with the microphone is over.
        reopensRef.current = 0;
        if (wentFlatRef.current) flatIsQuietRef.current = true;
        if (!flatIsQuietRef.current) flatReopenedRef.current = false;
        applyState("learner-speaking");
        instrument("vad.turnOpened", {
          scope: openTurn.scope,
          msSinceArmed: vadState.elapsedMs,
          noiseFloor: vadState.noiseFloor,
        }, openTurn.turnId);
        return;
      // A pause inside recitation. Nothing about the capture changes, which is
      // the entire point of having a short-pause threshold at all.
      case "short-silence":
      case "prolonged-silence":
        return;
      case "no-speech-yet":
        callbacks.current.onIdle?.();
        return;
      case "turn-ended":
        instrument("vad.turnEnded", {
          scope: openTurn.scope,
          vadEndReason: "silence",
          voicedMs: vadState.voicedMs,
          elapsedMs: vadState.elapsedMs,
          silenceMs: vadState.silenceMs,
          noiseFloor: vadState.noiseFloor,
        }, openTurn.turnId);
        closeTurn("silence");
        return;
      case "max-turn": {
        instrument("vad.turnEnded", {
          scope: openTurn.scope,
          vadEndReason: vadState.voicedMs < vadState.config.minSpeechMs ? "max-turn-no-speech" : "max-turn",
          voicedMs: vadState.voicedMs,
          elapsedMs: vadState.elapsedMs,
          silenceMs: vadState.silenceMs,
          noiseFloor: vadState.noiseFloor,
        }, openTurn.turnId);
        // The safety cap fired, but the learner never spoke: this is not an
        // attempt. Silence before first speech is never a failed recitation —
        // the recorder stops (the cap's safety job), but nothing is submitted
        // for review, so there is no "couldn't hear that clearly" and no
        // automatic retry loop. The lesson is told via onIdle so it can say
        // something gentle instead of failing the learner.
        if (vadState.voicedMs < vadState.config.minSpeechMs) {
          closeTurn("abandoned");
          applyState("waiting");
          callbacks.current.onIdle?.();
        } else {
          closeTurn("max-turn");
        }
        return;
      }
    }
  }, [applyState, closeTurn, instrument]);

  const vad = useVoiceActivity({ onEvent: handleVoiceEvent });
  const vadRef = useRef(vad);
  vadRef.current = vad;

  /**
   * Forget the last playback: its drain clock and the room samples taken
   * after it. Called whenever the microphone or the lesson is let go, so a
   * stop-and-quick-restart (or a Restart after a lost session) cannot treat
   * the new session's first sounds as the old session's playback tail.
   */
  const forgetPlayback = useCallback(() => {
    playbackEndedAtRef.current = null;
    vadRef.current?.stopWatchingRoom();
  }, []);

  const releaseMicrophone = useCallback(() => {
    microphoneRunRef.current += 1;
    reopeningRef.current = false;
    pendingScopeRef.current = null;
    deafMsRef.current = 0;
    if (inputTimerRef.current !== null) {
      clearInterval(inputTimerRef.current);
      inputTimerRef.current = null;
    }
    stopInterimTimer();
    const turn = openTurnRef.current;
    turn?.cancelDrain?.();
    forgetPlayback();
    vadRef.current?.release();
    if (turn?.recorder && turn.recorder.state !== "inactive") {
      try { turn.recorder.stop(); } catch { /* already stopped */ }
    }
    // The tracks are the microphone. Stopping them is what turns the browser's
    // recording indicator off, and it is not optional on the way out.
    streamRef.current?.getTracks().forEach((track) => {
      try { track.stop(); } catch { /* a track the browser already ended */ }
    });
    streamRef.current = null;
    openTurnRef.current = null;
  }, [forgetPlayback, stopInterimTimer]);

  const start = useCallback(async (): Promise<boolean> => {
    if (streamRef.current) {
      // A restart on the kept microphone is a new lesson: nothing the old
      // one played is a tail for it.
      forgetPlayback();
      orchestratorHoldRef.current = null;
      activeRef.current = true;
      setActive(true);
      // A session-loss recovery deliberately keeps the microphone stream open
      // so the learner is not prompted a second time. That loss is terminal
      // only for the old server lesson; an explicit restart makes this stream
      // runnable again. Leaving it as session-lost disables streaming forever.
      if (stateRef.current === "session-lost") applyState("waiting");
      return true;
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setFailure("no-device");
      applyState("microphone-unavailable");
      callbacks.current.onUnavailable?.("no-device");
      return false;
    }
    if (typeof window === "undefined" || typeof window.MediaRecorder !== "function") {
      setFailure("recorder-unsupported");
      applyState("microphone-unavailable");
      callbacks.current.onUnavailable?.("recorder-unsupported");
      return false;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      // Refusal and absence look the same from here and lead to the same
      // place: manual Study, which works, and which is never called hands-free.
      setFailure("permission-denied");
      applyState("microphone-unavailable");
      callbacks.current.onUnavailable?.("permission-denied");
      return false;
    }
    streamRef.current = stream;
    reopensRef.current = 0;
    flatReopenedRef.current = false;
    flatIsQuietRef.current = false;
    wentFlatRef.current = false;
    signalSeenRef.current = false;
    givenUpRef.current = false;
    setCannotHear(false);
    // A sentence cut off by Finish must not hold the next lesson's microphone.
    orchestratorHoldRef.current = null;
    if (!vadRef.current.attach(stream)) {
      // The stream is real but nothing can analyse it. Hand the microphone back
      // rather than holding a device for a feature that cannot run.
      releaseMicrophone();
      setFailure("analysis-unsupported");
      applyState("microphone-unavailable");
      callbacks.current.onUnavailable?.("analysis-unsupported");
      return false;
    }
    setFailure(null);
    activeRef.current = true;
    setActive(true);
    applyState("waiting");
    if (inputTimerRef.current !== null) clearInterval(inputTimerRef.current);
    inputTimerRef.current = setInterval(() => checkInputRef.current(), HANDS_FREE_TIMING.inputCheckMs);
    return true;
  }, [applyState, forgetPlayback, releaseMicrophone]);

  /** Why the microphone cannot hear right now, or null when it can. */
  const inputFault = useCallback((): InputFault | null => {
    const track = trackOf(streamRef.current);
    if (track?.readyState === "ended") return "track-ended";
    if (track?.muted === true) return "track-muted";
    const { contextState, flatMs } = vadRef.current.input();
    if (contextState !== null && contextState !== "running") return "context-stopped";
    const quietAllowed = flatIsQuietRef.current || (flatReopenedRef.current && signalSeenRef.current);
    const flatLimitMs = quietAllowed ? HANDS_FREE_TIMING.flatAgainMs : HANDS_FREE_TIMING.flatInputMs;
    if (openTurnRef.current && flatMs !== null && flatMs >= flatLimitMs) return "no-signal";
    return null;
  }, []);

  /**
   * Ask for the microphone again, because the one held can no longer hear.
   *
   * An iPhone mutes a live microphone track when its own voice speaks, and a
   * page cannot unmute it: a new request is the only way back. The held one is
   * released first, because a phone mutes the older of two. The recording in
   * progress is dropped, never submitted: with part of it missing, what is left
   * would read as words the learner did not say.
   *
   * The last request leaves out echo cancelling. With it, phones take the sound
   * from their call microphone, which another app or a headset may have taken
   * while the ordinary one still works. The lesson never listens while it is speaking.
   */
  const reopenMicrophone = useCallback(async (fault: InputFault): Promise<void> => {
    if (reopeningRef.current) return;
    const wanted = openTurnRef.current?.scope ?? pendingScopeRef.current;
    closeTurn("abandoned");
    applyState("waiting");
    pendingScopeRef.current = wanted;
    deafMsRef.current = 0;
    if (fault === "no-signal") flatReopenedRef.current = true;
    diagnosticRef.current = { reopened: diagnosticRef.current.reopened + 1, lastFault: fault };
    reopensRef.current += 1;

    /** The learner's own press can reopen it where the page may not. */
    const handBack = () => {
      pendingScopeRef.current = null;
      givenUpRef.current = true;
      setCannotHear(true);
      if (stateRef.current === "waiting") applyState("paused");
    };
    if (reopensRef.current > MAX_INPUT_REOPENS) { handBack(); return; }

    reopeningRef.current = true;
    const run = microphoneRunRef.current;
    trackOf(streamRef.current)?.stop?.();
    forgetPlayback();
    vadRef.current.release();
    // None before the first: that one may be inside the learner's own press.
    const pauseMs = (reopensRef.current - 1) * REOPEN_PAUSE_MS;
    if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    if (microphoneRunRef.current !== run) return;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: reopensRef.current < MAX_INPUT_REOPENS ? true : { echoCancellation: false },
      });
    } catch { /* refused, or taken by something else */ }
    if (microphoneRunRef.current !== run) {
      // The session ended while the browser was answering.
      stream?.getTracks().forEach((track) => track.stop());
      return;
    }
    reopeningRef.current = false;
    if (!stream) { handBack(); return; }
    // What the last one carried says nothing about this one.
    signalSeenRef.current = false;
    wentFlatRef.current = false;
    streamRef.current = stream;
    if (!vadRef.current.attach(stream)) {
      // Nothing can measure it: release it, so the next press starts afresh.
      stream.getTracks().forEach((track) => track.stop());
      handBack();
    }
    // The next check opens the turn that was waiting for this.
  }, [applyState, closeTurn, forgetPlayback]);

  /**
   * Whether a microphone the lesson is relying on can hear, a few times a
   * second. Only while a turn is open or wanted: silence during the app's own
   * voice is expected, and a paused lesson is not listening.
   */
  const checkInput = useCallback(() => {
    if (!activeRef.current || reopeningRef.current) return;
    if (!openTurnRef.current && !pendingScopeRef.current) { deafMsRef.current = 0; return; }
    // A page in the background may not ask for the microphone.
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const fault = inputFault();
    if (fault === null) {
      deafMsRef.current = 0;
      if (openTurnRef.current) {
        const { flatMs } = vadRef.current.input();
        // Working means carrying a signal, not merely reporting no fault yet.
        if (flatMs === 0) signalSeenRef.current = true;
        if (!flatMs) hearingMsRef.current += HANDS_FREE_TIMING.inputCheckMs;
        if (hearingMsRef.current >= INPUT_STEADY_MS) reopensRef.current = 0;
        if (flatMs !== null && flatMs >= HANDS_FREE_TIMING.flatInputMs) wentFlatRef.current = true;
      }
      const wanted = pendingScopeRef.current;
      if (wanted) listenRef.current(wanted);
      return;
    }
    hearingMsRef.current = 0;
    if (fault === "context-stopped") vadRef.current.wake();
    deafMsRef.current += HANDS_FREE_TIMING.inputCheckMs;
    const canReturn = fault === "track-muted" || fault === "context-stopped";
    if (canReturn && deafMsRef.current < HANDS_FREE_TIMING.inputGraceMs) return;
    void reopenMicrophone(fault);
  }, [inputFault, reopenMicrophone]);
  const checkInputRef = useRef(checkInput);
  checkInputRef.current = checkInput;

  /**
   * Cut one rolling chunk from the turn as it stands.
   *
   * Only for an ayah turn, only once the learner has actually started, and only
   * where the caller wants them. A focused word attempt is never streamed: the
   * live contract requires it to be a completed turn, and a partial one would
   * be refused — correctly, because half of a one-word answer is not an answer.
   */
  const cutInterim = useCallback(() => {
    const turn = openTurnRef.current;
    if (!turn || turn.scope !== "ayah") return;
    if (!callbacks.current.onInterim) return;
    if (stateRef.current !== "learner-speaking") return;
    if (!turn.chunks.length) return;
    const mimeType = turnMimeType(turn.chunks[0]?.type || turn.recorder?.mimeType);
    callbacks.current.onInterim({
      // Cumulative: the whole utterance so far, so it decodes on its own and
      // the server can align every word before the one it is asking about.
      blob: new Blob(turn.chunks, { type: mimeType }),
      mimeType,
      scope: turn.scope,
      turnId: turn.turnId,
      captureStartedAtMs: turn.startedAtMs,
      captureEndedAtMs: Date.now(),
    });
  }, []);

  const setInterimPace = useCallback((intervalMs: number) => {
    if (interimPaceRef.current === intervalMs) return;
    interimPaceRef.current = intervalMs;
    // The answer that sets the pace can arrive after a turn is already open.
    if (interimTimerRef.current === null) return;
    clearInterval(interimTimerRef.current);
    interimTimerRef.current = setInterval(cutInterim, intervalMs);
  }, [cutInterim]);

  const listen = useCallback((nextScope: TutorTurnScope) => {
    if (!activeRef.current || !streamRef.current) return;
    if (checkingRef.current) return;
    // Never on top of the app's own voice, and never on top of an open turn.
    if (stateRef.current === "app-speaking" || stateRef.current === "qari-playing") return;
    if (stateRef.current === "paused" || stateRef.current === "session-lost" || stateRef.current === "microphone-unavailable") return;
    if (pageAudioRef.current || orchestratorHoldRef.current) return;
    if (openTurnRef.current) return;
    // Never say "Listening" on a microphone that cannot hear. The turn is
    // remembered, and opens as soon as the microphone is back.
    if (reopeningRef.current || inputFault() !== null) {
      pendingScopeRef.current = nextScope;
      vadRef.current.wake();
      return;
    }
    pendingScopeRef.current = null;

    const id = turnCounterRef.current + 1;
    turnCounterRef.current = id;
    const turn: OpenTurn = {
      id,
      turnId: newTurnId(),
      scope: nextScope,
      startedAtMs: Date.now(),
      endedAtMs: null,
      recorder: null,
      chunks: [],
      submit: null,
      settled: false,
      flushTimer: null,
      endReason: "abandoned",
      armed: false,
      cancelDrain: null,
    };

    let recorder: MediaRecorder;
    try {
      const mimeType = preferredMimeType();
      recorder = new MediaRecorder(streamRef.current, mimeType ? { mimeType } : undefined);
    } catch {
      try {
        recorder = new MediaRecorder(streamRef.current);
      } catch {
        setFailure("recorder-unsupported");
        applyState("microphone-unavailable");
        callbacks.current.onUnavailable?.("recorder-unsupported");
        return;
      }
    }
    turn.recorder = recorder;

    // Both handlers close over `turn`. A late event from this recorder lands in
    // this turn's array however many turns have started since, and an abandoned
    // turn's array is never read.
    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data?.size) turn.chunks.push(event.data);
    };
    // The final `dataavailable` has arrived by now, so this is where a
    // submitted turn is actually assembled.
    recorder.onstop = () => settleTurn(turn, "recorder-stop");
    recorder.onerror = () => {
      // A recorder that failed mid-turn has nothing trustworthy to submit.
      if (openTurnRef.current === turn) closeTurn("abandoned");
      else settleTurn(turn, "recorder-error");
    };

    openTurnRef.current = turn;
    emitAttemptTrace(callbacks.current.onAttemptTrace, {
      stage: "capture.started",
      path: "final",
      attemptId: turn.turnId,
      correlationId: null,
      details: { scope: nextScope },
    });
    setScope(nextScope);
    setTurnId(turn.turnId);
    applyState("learner-listening");
    callbacks.current.onShadowCapture?.({
      type: "turn-opened", turnId: turn.turnId, scope: nextScope, audio: vadRef.current.audioGraph(),
    });
    const config = voiceActivityConfigFor(nextScope);
    const armDetector = (replay: VoiceActivitySample[] = []) => {
      if (openTurnRef.current !== turn) return;
      turn.cancelDrain = null;
      turn.armed = true;
      callbacks.current.onShadowCapture?.({
        type: "turn-armed", turnId: turn.turnId,
        replayMs: replay.length ? replay[replay.length - 1].atMs - replay[0].atMs + config.frameMs : 0,
      });
      stopInterimTimer();
      if (nextScope === "ayah" && callbacks.current.onInterim) {
        interimTimerRef.current = setInterval(cutInterim, interimPaceRef.current);
      }
      // Ungate before arming, or the first frames of the learner's turn are
      // dropped as if the app were still speaking.
      vadRef.current.setGated(false);
      vadRef.current.arm(config, replay);
    };
    // 250ms slices: small enough that a rolling chunk is close to current,
    // large enough not to fragment a turn into hundreds of blobs. The
    // recorder starts now, whatever the detector does, so a learner who
    // begins the instant the teacher stops is never clipped.
    try { recorder.start(250); } catch { /* a recorder already running */ }

    stopInterimTimer();
    const endedAt = playbackEndedAtRef.current;
    if (endedAt !== null && Date.now() - endedAt < HANDS_FREE_TIMING.postPlaybackWindowMs) {
      // The app was just audible. Keep the detector gated until its tail has
      // left the room — see `postPlaybackWindowMs` — so the app's own voice
      // can never open, or count towards, a learner turn.
      vadRef.current.setGated(true);
      turn.cancelDrain = vadRef.current.awaitQuiet(
        {
          config,
          quietMs: HANDS_FREE_TIMING.postPlaybackQuietMs,
          echoMaxMs: HANDS_FREE_TIMING.postPlaybackEchoMaxMs,
          capMs: HANDS_FREE_TIMING.postPlaybackDrainCapMs,
        },
        (_settledBy, replay) => armDetector(replay),
      );
    } else {
      armDetector();
    }
  }, [applyState, closeTurn, cutInterim, inputFault, settleTurn, stopInterimTimer]);
  const listenRef = useRef(listen);
  listenRef.current = listen;

  const finish = useCallback(() => closeTurn("manual"), [closeTurn]);

  const interrupt = useCallback((): boolean => {
    pendingScopeRef.current = null;
    vadRef.current.setGated(true);
    const closed = closeTurn("interrupt");
    if (stateRef.current !== "session-lost") applyState("waiting");
    return closed;
  }, [applyState, closeTurn]);

  /**
   * One app/page hold ended. If another is still audible the state follows
   * it; only when every hold has ended is the room quiet — the drain clock
   * starts and the room is watched for a tail until the next turn opens.
   */
  const endHold = useCallback(() => {
    if (orchestratorHoldRef.current) {
      applyState(orchestratorHoldRef.current === "coach" ? "app-speaking" : "qari-playing");
      return;
    }
    if (pageAudioRef.current) {
      applyState("qari-playing");
      return;
    }
    if (stateRef.current === "app-speaking" || stateRef.current === "qari-playing") {
      // The moment the app stopped being audible: the next turn drains its
      // echo before the detector may hear anything.
      playbackEndedAtRef.current = Date.now();
      vadRef.current.watchRoom();
      applyState("waiting");
    }
  }, [applyState]);

  /** The orchestrator has let go: no hold of its own survives a pause or loss. */
  const clearOrchestratorHold = useCallback(() => {
    orchestratorHoldRef.current = null;
  }, []);

  const holdForPlayback = useCallback((kind: "coach" | "qari") => {
    // Gate first. A frame sampled between closing the turn and the gate going
    // up would be the app's own audio arriving as the learner's.
    vadRef.current.setGated(true);
    vadRef.current.stopWatchingRoom();
    pendingScopeRef.current = null;
    orchestratorHoldRef.current = kind;
    closeTurn("abandoned");
    applyState(kind === "coach" ? "app-speaking" : "qari-playing");
  }, [applyState, closeTurn]);

  const releasePlayback = useCallback(() => {
    orchestratorHoldRef.current = null;
    // Page audio may still be audible: the orchestrator finishing its
    // sequence does not by itself make the room quiet.
    endHold();
  }, [endHold]);

  const setPageAudio = useCallback((playing: boolean) => {
    if (playing) {
      pageAudioRef.current = true;
      pendingScopeRef.current = null;
      vadRef.current.setGated(true);
      vadRef.current.stopWatchingRoom();
      closeTurn("abandoned");
      if (activeRef.current && canHoldForPage(stateRef.current)) applyState("qari-playing");
      return;
    }
    if (!pageAudioRef.current) return;
    pageAudioRef.current = false;
    // The orchestrator may still be speaking or playing: stay held for it.
    endHold();
  }, [applyState, closeTurn, endHold]);

  const setChecking = useCallback((checking: boolean) => {
    checkingRef.current = checking;
    if (checking) {
      vadRef.current.setGated(true);
      pendingScopeRef.current = null;
      closeTurn("abandoned");
      applyState("checking");
      return;
    }
    if (stateRef.current === "checking") applyState("waiting");
  }, [applyState, closeTurn]);

  const pause = useCallback(() => {
    vadRef.current.setGated(true);
    pendingScopeRef.current = null;
    // The orchestrator is disabled while paused and its run is cancelled
    // without a release; its hold must not outlive it.
    clearOrchestratorHold();
    // Abandoned, not submitted: stepping away is not an attempt, and a lesson
    // must never record progress because a learner stopped.
    closeTurn("abandoned");
    applyState("paused");
  }, [applyState, clearOrchestratorHold, closeTurn]);

  const resume = useCallback(() => {
    if (stateRef.current !== "paused") return;
    applyState("waiting");
    // This runs inside the learner's press, which is when a phone allows the
    // audio graph to start and the microphone to be asked for.
    reopensRef.current = 0;
    flatReopenedRef.current = false;
    vadRef.current.wake();
    const fault = inputFault();
    const givenUp = givenUpRef.current;
    givenUpRef.current = false;
    setCannotHear(false);
    if (fault === "track-ended" || fault === "track-muted") void reopenMicrophone(fault);
    else if (givenUp) void reopenMicrophone(diagnosticRef.current.lastFault ?? "no-signal");
  }, [applyState, inputFault, reopenMicrophone]);

  const stop = useCallback(() => {
    clearOrchestratorHold();
    pageAudioRef.current = false;
    closeTurn("abandoned");
    releaseMicrophone();
    activeRef.current = false;
    checkingRef.current = false;
    setCannotHear(false);
    setActive(false);
    setScope(null);
    setTurnId(null);
    applyState("idle");
  }, [applyState, clearOrchestratorHold, closeTurn, releaseMicrophone]);

  const markSessionLost = useCallback(() => {
    vadRef.current.setGated(true);
    pendingScopeRef.current = null;
    clearOrchestratorHold();
    forgetPlayback();
    closeTurn("abandoned");
    applyState("session-lost");
  }, [applyState, clearOrchestratorHold, closeTurn, forgetPlayback]);

  // Leaving Study, closing the tab, or unmounting for any other reason gives
  // the microphone back. A hands-free feature that leaks a live track is worse
  // than one that does not exist.
  useEffect(() => () => {
    releaseMicrophone();
    activeRef.current = false;
  }, [releaseMicrophone]);

  const inputDiagnostic = useCallback((): MicrophoneDiagnostic => {
    const track = trackOf(streamRef.current);
    return {
      ...vadRef.current.input(),
      track: !track ? "none" : track.readyState === "ended" ? "ended" : track.muted ? "muted" : "live",
      ...diagnosticRef.current,
      carriedSound: signalSeenRef.current,
      state: stateRef.current,
      turn: openTurnRef.current?.scope ?? null,
    };
  }, []);

  return {
    inputDiagnostic,
    supported: continuousAudioSupported(),
    active,
    state,
    failure,
    cannotHear,
    scope,
    turnId,
    level: vad.level,
    start,
    listen,
    finish,
    interrupt,
    holdForPlayback,
    releasePlayback,
    setPageAudio,
    setChecking,
    setInterimPace,
    pause,
    resume,
    stop,
    markSessionLost,
  };
}
