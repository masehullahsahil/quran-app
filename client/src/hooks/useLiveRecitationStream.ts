/**
 * The live stream: rolling learner audio out, a server verdict back.
 *
 * This is what makes mid-ayah interruption real rather than a shape waiting for
 * one. While the learner is reciting, `useContinuousTutorAudio` cuts a rolling
 * chunk at the pace the server set; this hook sends each one to
 * `recitation.ingestLiveAudio`, where the server transcribes it, aligns it
 * against the canonical ayah, and — only once its stability rule holds — emits
 * `word-omitted` and tells the browser to interrupt.
 *
 * **The browser sends audio and identifiers. Nothing else.** No Quran text, no
 * expected word, no current position, no correction decision. Every one of
 * those is loaded server-side from the trusted Tutor session; the input schema
 * is `.strict()` and has no field that could carry them. What comes back is not
 * a transcript to interpret either: an interruption arrives with the server's
 * own decided session and action, stored exactly as a finished recording's
 * handoff is stored.
 *
 * ## Ordering, and why there is a queue
 *
 * The server reserves **one in-flight input per stream** and accepts **exactly
 * the next sequence**. Firing two chunks at once would have one of them
 * rejected for a sequence gap, so this hook serialises: at most one request is
 * outstanding, and the next sequence is taken from the server's own
 * `acknowledgement.appliedSequence` rather than from a local counter that could
 * drift past a rejection.
 *
 * A rolling chunk that arrives while one is in flight is **dropped, not
 * queued**. Each chunk is cumulative — the whole utterance so far — so the next
 * one carries everything the dropped one did and more. Queueing them would send
 * the server a backlog of stale prefixes of audio it has already heard.
 *
 * ## A request whose outcome is unknown
 *
 * Every live request is in exactly one of three states, and the difference
 * between the last two is the whole of this section:
 *
 *   * **not sent** — nothing has left the browser, and the audio may be
 *     replaced freely by a newer, longer sample;
 *   * **unresolved** — it left the browser and no answer came back. The server
 *     may have transcribed it, confirmed an omission, moved the Tutor, and had
 *     its response lost on the way home;
 *   * **acknowledged** — the server answered, whatever it said.
 *
 * The dangerous case is the middle one, and the tempting mistake is to shrug
 * and send the next cumulative chunk. That is not a retry: it is a *different*
 * input, under a different chunk id, carrying different audio. The server has
 * no way to recognise it as the same logical operation, so the trusted outcome
 * it already committed — quite possibly an interruption the learner needs — is
 * never replayed, and the browser goes on reciting past a correction that has
 * already happened.
 *
 * So an unresolved request is **retained exactly** and retried byte for byte:
 * same stream, same session reference, same turn id, same chunk id, same
 * sequence, same audio, same timestamps, same stability, same scope. #63 keeps
 * the latest committed response and replays it for a duplicate of that input,
 * so the retry returns the original event, Tutor handoff, directive and result
 * without transcribing or applying anything twice. A replayed duplicate is
 * therefore processed exactly as the original answer would have been.
 *
 * Newer audio arriving meanwhile is dropped rather than sent — a later
 * cumulative sample contains it — and it may never leapfrog the unresolved
 * request. After a bounded number of attempts the stream gives up and closes:
 * the lesson falls back to finalised turns, which work, and nothing is
 * fabricated.
 *
 * ## Word turns are never streamed
 *
 * The live contract requires a focused word attempt to be a completed turn, and
 * the server refuses an open one. That is the right rule — half of a one-word
 * answer is not an answer — and the capture hook honours it by never cutting
 * rolling chunks for a word turn. The same goes for any turn taken while a
 * correction is open: the server refuses those too, and
 * `acceptsInterimAudio` is what stops them being sent.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import type { LiveInputAcknowledgementStatus, LiveListeningDirective } from "@shared/liveRecitation";
import type { SupportedLanguageCode } from "@shared/languages";
import type { LearningLevel } from "@shared/learningPath";
import {
  acceptsInterimAudio,
  type LiveSessionReference,
  type LiveTutorServerEvent,
} from "@/lib/tutorLiveTransport";
import {
  attemptErrorCode,
  emitAttemptTrace,
  type AttemptSkipReason,
  type AttemptTraceFn,
} from "@/lib/validationCapture";
import { HANDS_FREE_TIMING } from "@/lib/handsFreePlan";
import type { InterimTurnAudio } from "./useContinuousTutorAudio";

export type UseLiveRecitationStreamInput = {
  /** False whenever the hands-free session is not running. */
  enabled: boolean;
  /** The trusted Tutor session, or null. Reference only. */
  reference: LiveSessionReference | null;
  learningLevel: LearningLevel;
  uiLanguage: SupportedLanguageCode;
  /**
   * Every server answer, already mapped. The caller decides what to show.
   * Answers to an ingest request also carry {@link LiveAnswerMeta}: the join
   * IDs and client-clock timing of that request, for validation timing only.
   */
  onEvent: (event: LiveTutorServerEvent, meta?: LiveAnswerMeta) => void;
  /**
   * Additive validation instrumentation: the stream opening (or not), the
   * server reporting the stream lost, and the live path giving up after its
   * bounded retries. Numbers, enums and join IDs only. Never changes
   * streaming behavior.
   */
  onInstrument?: (kind: LiveStreamInstrumentKind, details: Record<string, unknown>) => void;
  /**
   * Additive validation tracing: why each rolling chunk was or was not sent,
   * and how each send resolved. Identifiers, enums, and sizes only — never
   * the audio. Interim chunks never reach the acoustic evaluator; this exists
   * so their drops are not mistaken for missing final submissions.
   */
  onAttemptTrace?: AttemptTraceFn;
};

export type LiveStreamInstrumentKind = "interim.abandoned" | "stream.opened" | "stream.lost";

/**
 * The request an answer belongs to, as the browser knows it: join IDs and
 * client-clock instants. Never the audio, never its hash. Computed for every
 * answer (two clock reads); read only by staff validation wiring.
 */
export type LiveAnswerMeta = {
  streamId: string;
  turnId: string;
  chunkId: string;
  sequence: number;
  /** 1-based send attempt that produced this answer. */
  sendAttempt: number;
  captureEndedAtMs: number;
  requestSentAtMs: number;
  responseReceivedAtMs: number;
  /** The server's acknowledgement of this request. */
  acknowledgementStatus: LiveInputAcknowledgementStatus;
  appliedSequence: number;
};

/**
 * How hard the browser tries to resolve a request whose outcome it does not
 * know.
 *
 * Bounded on purpose. The point of retrying is to learn what the server already
 * decided, not to get audio through at any cost: if the live path is down, the
 * lesson still works on finalised turns and that is where it should end up
 * rather than in an unbounded loop.
 */
export const LIVE_RETRY = {
  /** Attempts in total, including the first send. */
  maxAttempts: 3,
  /** Wait between attempts. Short: an interruption the learner is owed. */
  delayMs: 400,
} as const;

/**
 * Waiting when the server answered "not now".
 *
 * Neither case ends live tracking: a limit clears by itself at a known time,
 * and an unavailable lesson store still has the lesson in it.
 */
export const LIVE_PAUSE = {
  /** Used for a rate limit whose answer did not say how long to wait. */
  rateLimitedMs: 60_000,
  unavailableMs: 5_000,
} as const;

/** How a failed request is handled. Decided by whether the server answered. */
function classifyLiveFailure(error: unknown): "network" | "rate-limited" | "unavailable" | "server-error" {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
  if (code === "TOO_MANY_REQUESTS") return "rate-limited";
  if (code === "SERVICE_UNAVAILABLE") return "unavailable";
  return typeof code === "string" ? "server-error" : "network";
}

/** How long a rate-limited answer asked to wait. */
export function rateLimitPauseMs(error: unknown): number {
  const seconds = (error as { data?: { retryAfterSeconds?: unknown } } | null)?.data?.retryAfterSeconds;
  return typeof seconds === "number" && seconds > 0 ? seconds * 1_000 : LIVE_PAUSE.rateLimitedMs;
}

/** The exact request, kept so a retry can be the same logical input. */
type LiveIngestPayload = {
  session: LiveSessionReference;
  streamId: string;
  turnId: string;
  chunkId: string;
  sequence: number;
  attemptScope: "ayah";
  stability: "interim";
  turnComplete: false;
  captureStartedAtMs: number;
  captureEndedAtMs: number;
  audioBase64: string;
  mimeType: InterimTurnAudio["mimeType"];
  learningLevel: LearningLevel;
  uiLanguage: SupportedLanguageCode;
};

type UnresolvedRequest = { payload: LiveIngestPayload; attempts: number };

export type LiveRecitationStream = {
  /** True once the server has bound a stream to this lesson. */
  open: boolean;
  /** The last directive the server gave. `wait` until it has given one. */
  directive: LiveListeningDirective;
  /** Send one rolling chunk. Dropped when the server would refuse it. */
  sendInterim: (chunk: InterimTurnAudio) => void;
  /** True while a request's outcome is unknown. Diagnostics only. */
  awaitingAnswer: boolean;
  /**
   * True once the live path was given up on for this session after its bounded
   * retries. A non-blocking UI indicator: the lesson continues on finalised
   * turns, and the learner is never stuck waiting on a stream that is gone.
   */
  interimAbandoned: boolean;
  /** How often the server wants rolling audio from this learner. */
  chunkIntervalMs: number;
};

/** A blob as the routes want it: base64, without the data-URL prefix. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The recording could not be read."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(blob);
  });
}

/**
 * A fresh id for every chunk the browser sends.
 *
 * Deliberately not `turnId:sequence`. The sequence does not advance when the
 * server declines a chunk, so an id built from it would repeat — and the server
 * deduplicates open chunks *by chunk id*, so the retry would be dismissed as a
 * duplicate no matter how much new audio it carried. The stream would go quiet
 * for the rest of the ayah and the omission would never be confirmed.
 *
 * Idempotency is not lost by this: the server also digests the audio, so a real
 * network retry of identical bytes is still caught. What changes is that a
 * *different* recording gets a different id, which is what it is.
 */
function chunkId(turnId: string, attempt: number): string {
  return `${turnId}:${attempt}`;
}

export function useLiveRecitationStream(input: UseLiveRecitationStreamInput): LiveRecitationStream {
  const startLive = trpc.recitation?.startLive?.useMutation?.();
  const ingest = trpc.recitation?.ingestLiveAudio?.useMutation?.();

  const [open, setOpen] = useState(false);
  const [directive, setDirective] = useState<LiveListeningDirective>("wait");
  const [awaitingAnswer, setAwaitingAnswer] = useState(false);
  const [interimAbandoned, setInterimAbandoned] = useState(false);
  const [chunkIntervalMs, setChunkIntervalMs] = useState<number>(HANDS_FREE_TIMING.interimChunkMs);

  const streamIdRef = useRef<string | null>(null);
  /** The last sequence the server says it applied. The next one is this plus 1. */
  const appliedSequenceRef = useRef(0);
  /** The request whose outcome is unknown, retained exactly for retry. */
  const unresolvedRef = useRef<UnresolvedRequest | null>(null);
  const inFlightRef = useRef(false);
  /** Nothing is sent before this time. The server asked for the wait. */
  const pausedUntilRef = useRef(0);
  /** Requests in a row the server answered with an error of its own. */
  const serverErrorsRef = useRef(0);
  const reopenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** How many chunks this browser has sent. Only ever used to make ids unique. */
  const sentCountRef = useRef(0);
  const directiveRef = useRef<LiveListeningDirective>("wait");
  /** Which session+revision an open was already attempted for. */
  const openedForRef = useRef<string | null>(null);
  /** Set once the live path has been given up on for this session. */
  const abandonedRef = useRef(false);
  /**
   * The session+revision whose stream the server reported lost. Fail closed:
   * no new stream is opened for it; a new session or revision may open one.
   * Kept apart from `openedForRef`, which `closeStream` clears.
   */
  const lostForRef = useRef<string | null>(null);
  /**
   * Bumped when a stream is closed as lost, so the open effect runs again. A
   * revision that advanced while the lost request was pending is a new key
   * that could not open then (the old stream still held `streamIdRef`); it
   * opens now. The lost key itself never does.
   */
  const [lostCount, setLostCount] = useState(0);
  /** Bumped to run the open effect again after the lesson store was down. */
  const [reopenCount, setReopenCount] = useState(0);
  /**
   * The tutor session every piece of stream state above belongs to: the open
   * stream, its sequence, an outstanding request, an abandonment, a lost key.
   * A stream is bound server-side to one session, so when the session changes
   * — Restart after the server lost the lesson opens `session-2#1` — all of it
   * is reset before anything is opened or sent for the new session. Without
   * this the old stream id held the hook (no open for the new session) and the
   * next chunk paired the old stream id with the new session.
   */
  const boundSessionRef = useRef<string | null>(null);
  /** Bumped by every close, so an open answer from before it is ignored. */
  const openGenerationRef = useRef(0);
  /**
   * The open call, held by reference. `useMutation` may hand back a new object
   * on any render; that must not count as a reason to open a stream again.
   */
  const startLiveRef = useRef(startLive?.mutateAsync);
  startLiveRef.current = startLive?.mutateAsync;
  const canStartLive = Boolean(startLive?.mutateAsync);
  const latest = useRef(input);
  latest.current = input;

  const setChannel = useCallback((next: LiveListeningDirective) => {
    directiveRef.current = next;
    setDirective(next);
  }, []);

  const clearRetry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const closeStream = useCallback(() => {
    clearRetry();
    if (reopenTimerRef.current !== null) {
      clearTimeout(reopenTimerRef.current);
      reopenTimerRef.current = null;
    }
    openGenerationRef.current += 1;
    streamIdRef.current = null;
    appliedSequenceRef.current = 0;
    sentCountRef.current = 0;
    unresolvedRef.current = null;
    inFlightRef.current = false;
    openedForRef.current = null;
    setAwaitingAnswer(false);
    setOpen(false);
    setChannel("wait");
  }, [clearRetry, setChannel]);

  /**
   * What the server said, applied once.
   *
   * The same function handles an original answer and a replayed duplicate,
   * which is the point: #63 gives a duplicate of the latest committed input the
   * original's event, handoff, directive and result, so there is nothing to
   * treat differently. An interruption acted on twice is harmless anyway — the
   * turn is already closed and the handoff carries the same revision, so the
   * teaching sequence is keyed to the same plan and performed once.
   */
  const handleAnswer = useCallback((
    answer: NonNullable<Awaited<ReturnType<NonNullable<typeof ingest>["mutateAsync"]>>>,
    meta: LiveAnswerMeta,
    requestSession: LiveSessionReference,
  ) => {
    // An answer for a stream this hook no longer holds — the session changed,
    // or the stream was closed, while the request was in flight — says
    // nothing about the current stream. It must not move its sequence, close
    // it, or mark the current session lost.
    if (meta.streamId !== streamIdRef.current) {
      latest.current.onEvent({ type: "not-applied", acknowledgement: answer.acknowledgement }, meta);
      return;
    }
    appliedSequenceRef.current = answer.acknowledgement.appliedSequence;
    setChannel(answer.nextChannel);

    if (answer.recognitionStatus === "unavailable") {
      // Interim diagnostics for the real-device failure hunt (2026-09-14):
      // the server transcribes every rolling chunk, and an "unavailable" here
      // means the provider call failed — the server log names the class.
      console.info("[live] interim transcription unavailable", {
        sequence: answer.acknowledgement.sequence,
      });
    }

    if (answer.acknowledgement.status === "lost-stream") {
      // The stream is gone: it went unused past its lifetime. Fail closed:
      // stop streaming rather than sending chunks into a stream nobody holds.
      // The lesson itself is a separate question, and the next finalised turn
      // is what answers it.
      latest.current.onInstrument?.("stream.lost", {
        streamId: meta.streamId,
        sequence: answer.acknowledgement.sequence,
        appliedSequence: answer.acknowledgement.appliedSequence,
        attempt: meta.sendAttempt,
      });
      // The lost key is the session+revision the request named — the one the
      // server reported lost — not whatever the page has moved on to since.
      lostForRef.current = `${requestSession.sessionId}#${requestSession.revision}`;
      closeStream();
      setLostCount((count) => count + 1);
      latest.current.onEvent({ type: "not-applied", acknowledgement: answer.acknowledgement }, meta);
      return;
    }
    if (answer.tutor?.status === "lost") {
      latest.current.onEvent({ type: "lost" }, meta);
      return;
    }
    // The one authoritative outcome, whether this answer is the original or
    // #63 replaying it. Everything needed to act on it is here: the omission
    // the server confirmed and the turn it decided. Nothing is derived.
    if (answer.event && answer.tutor?.status === "updated" && answer.tutor.session) {
      latest.current.onEvent({
        type: "interrupt",
        omission: answer.event,
        session: answer.tutor.session,
        action: answer.tutor.action,
      }, meta);
      return;
    }
    if (answer.acknowledgement.status !== "applied") {
      // A duplicate carrying nothing authoritative, an out-of-order arrival, or
      // a chunk the server refused. Bookkeeping, and never learner-visible.
      latest.current.onEvent({ type: "not-applied", acknowledgement: answer.acknowledgement }, meta);
      return;
    }
    // Following along. Provisional by definition, and never rendered as a
    // correction: `possible-skip` lives in here and stays here.
    latest.current.onEvent({ type: "tracking", directive: answer.nextChannel, stream: answer.stream }, meta);
  }, [closeStream, setChannel]);

  /**
   * Attempt one request, and hold onto it until its outcome is known.
   *
   * A rejection is not a failure to send — it is a failure to *learn what
   * happened*. The request stays exactly as it was so the next attempt is the
   * same logical input and #63 can recognise it.
   */
  const attempt = useCallback((request: UnresolvedRequest) => {
    const mutate = ingest?.mutateAsync;
    if (!mutate) return;
    inFlightRef.current = true;
    setAwaitingAnswer(true);
    const traceIds = { path: "interim" as const, attemptId: request.payload.chunkId, correlationId: null };
    const sentAtMs = Date.now();
    const sendAttempt = request.attempts + 1;
    const streamIdForTrace = request.payload.streamId;
    emitAttemptTrace(latest.current.onAttemptTrace, {
      ...traceIds,
      stage: "submission.started",
      details: {
        route: "live",
        attempt: sendAttempt,
        sequence: request.payload.sequence,
        // A retry re-sends the retained request byte for byte.
        retry: request.attempts > 0,
        streamId: streamIdForTrace,
      },
    });
    /** Whether this request still belongs to the stream the hook holds. */
    const current = () => streamIdRef.current === streamIdForTrace;
    void Promise.resolve(mutate(request.payload))
      .then((answer) => {
        const receivedAtMs = Date.now();
        // Resolved, whatever it says. The request is no longer unknown — but
        // only the current stream's bookkeeping is this request's to clear.
        if (current()) {
          unresolvedRef.current = null;
          serverErrorsRef.current = 0;
          setAwaitingAnswer(false);
        }
        emitAttemptTrace(latest.current.onAttemptTrace, {
          ...traceIds,
          stage: "submission.responded",
          details: {
            route: "live",
            attempt: sendAttempt,
            elapsedMs: receivedAtMs - sentAtMs,
            acknowledgementStatus: answer?.acknowledgement?.status,
            appliedSequence: answer?.acknowledgement?.appliedSequence,
            recognitionStatus: answer?.recognitionStatus,
            streamId: streamIdForTrace,
          },
        });
        if (answer) {
          handleAnswer(answer, {
            streamId: request.payload.streamId,
            turnId: request.payload.turnId,
            chunkId: request.payload.chunkId,
            sequence: request.payload.sequence,
            sendAttempt,
            captureEndedAtMs: request.payload.captureEndedAtMs,
            requestSentAtMs: sentAtMs,
            responseReceivedAtMs: receivedAtMs,
            acknowledgementStatus: answer.acknowledgement.status,
            appliedSequence: answer.acknowledgement.appliedSequence,
          }, request.payload.session);
        }
      })
      .catch((error: unknown) => {
        const failure = classifyLiveFailure(error);
        // Counts tries that went unanswered. A store that is down answered, and
        // the same request is asked again later without using up a retry.
        if (failure !== "unavailable") request.attempts += 1;
        if (failure === "server-error") serverErrorsRef.current += 1;
        const giveUp = failure === "network"
          ? request.attempts >= LIVE_RETRY.maxAttempts
          : failure === "server-error" && serverErrorsRef.current >= LIVE_RETRY.maxAttempts;
        // A request for a stream already closed (or a previous session's) is
        // not retried and cannot abandon the stream that replaced it.
        if (!current()) return;
        emitAttemptTrace(latest.current.onAttemptTrace, {
          ...traceIds,
          stage: "submission.failed",
          details: {
            route: "live",
            attempt: sendAttempt,
            elapsedMs: Date.now() - sentAtMs,
            errorCode: attemptErrorCode(error),
            willRetry: failure === "unavailable" || failure === "network" && !giveUp,
            streamId: streamIdForTrace,
          },
        });
        if (failure === "rate-limited" || failure === "server-error" && !giveUp) {
          // The server answered: this audio was not applied, so there is
          // nothing to resolve. The next chunk contains it, and goes when the
          // limit has cleared.
          if (failure === "rate-limited") pausedUntilRef.current = Date.now() + rateLimitPauseMs(error);
          unresolvedRef.current = null;
          setAwaitingAnswer(false);
          return;
        }
        if (giveUp) {
          // Bounded. The live path is down; the lesson continues on finalised
          // turns, and nothing about the Quran is invented to cover the gap.
          // This was previously silent, which made "the tutor stopped
          // interrupting mid-ayah" indistinguishable from "the learner stopped
          // making mistakes". Record the give-up and raise the indicator.
          unresolvedRef.current = null;
          abandonedRef.current = true;
          setInterimAbandoned(true);
          latest.current.onInstrument?.("interim.abandoned", {
            attempts: request.attempts,
            sequence: request.payload.sequence,
            streamId: streamIdForTrace,
          });
          closeStream();
          return;
        }
        unresolvedRef.current = request;
        clearRetry();
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null;
          const pending = unresolvedRef.current;
          if (!pending || inFlightRef.current) return;
          if (failure === "unavailable" && latest.current.reference?.revision !== pending.payload.session.revision) {
            // The lesson moved on while the store was down. An answer about
            // where it used to be has nothing left to say.
            unresolvedRef.current = null;
            setAwaitingAnswer(false);
            return;
          }
          attempt(pending);
        }, failure === "unavailable" ? LIVE_PAUSE.unavailableMs : LIVE_RETRY.delayMs);
      })
      .finally(() => {
        if (current()) inFlightRef.current = false;
      });
  }, [clearRetry, closeStream, handleAnswer, ingest]);

  /**
   * Open a stream for this lesson.
   *
   * One per tutor session. The server generates the id and binds it to the
   * session it already holds; the browser names the session and nothing else.
   * A failure here is not an error the learner reads — the lesson simply runs
   * on finalised turns, which is the whole feature minus the interruption.
   *
   * Keyed by session *and revision*: a bind refused as stale is not retried at
   * the same revision, and is retried at the next one. `Home.tsx` awaits the
   * `start` handoff before enabling this at all, so the first attempt already
   * names the revision that intent produced.
   */
  useEffect(() => {
    const reference = input.reference;
    const startLiveCall = startLiveRef.current;
    if (!input.enabled || !reference) {
      abandonedRef.current = false;
      lostForRef.current = null;
      boundSessionRef.current = null;
      setInterimAbandoned(false);
      closeStream();
      return;
    }
    if (boundSessionRef.current !== reference.sessionId) {
      // A different tutor session: nothing from the previous one carries
      // over. Its stream is closed (and any request still in flight for it
      // is ignored when it answers), its abandonment and lost key are
      // forgotten, and the new session opens its own stream below.
      // Fail-closed is per session+revision and stays so: the lost key named
      // the old session, which this lesson no longer is.
      if (boundSessionRef.current !== null) {
        abandonedRef.current = false;
        lostForRef.current = null;
        setInterimAbandoned(false);
        closeStream();
      }
      boundSessionRef.current = reference.sessionId;
    }
    if (!startLiveCall || abandonedRef.current) return;
    const key = `${reference.sessionId}#${reference.revision}`;
    if (openedForRef.current === key || lostForRef.current === key || streamIdRef.current) return;
    openedForRef.current = key;
    // A new session gets a clean indicator; a previous abandonment must not
    // linger into a lesson that has a working stream again.
    setInterimAbandoned(false);

    const openRequestedAtMs = Date.now();
    const generation = openGenerationRef.current;
    void Promise.resolve(startLiveCall({ session: reference }))
      .then((answer) => {
        if (!answer) return;
        // Closed (a session change, a loss, disabling) since this open was
        // asked for: its stream belongs to a lesson the hook has left.
        if (openGenerationRef.current !== generation) return;
        latest.current.onInstrument?.("stream.opened", {
          outcome: answer.stream ? "opened" : "no-stream",
          streamId: answer.stream?.streamId,
          lastSequence: answer.stream?.lastSequence,
          directive: answer.nextChannel,
          elapsedMs: Date.now() - openRequestedAtMs,
          tutorStatus: answer.tutor?.status,
        });
        if (answer.chunkIntervalMs) setChunkIntervalMs(answer.chunkIntervalMs);
        if (!answer.stream) {
          // Stale, lost, or a lesson in a state that cannot be streamed.
          // Nothing is invented from here.
          streamIdRef.current = null;
          setOpen(false);
          if (answer.tutor?.status === "lost") latest.current.onEvent({ type: "lost" });
          return;
        }
        streamIdRef.current = answer.stream.streamId;
        appliedSequenceRef.current = answer.stream.lastSequence;
        setOpen(true);
        setChannel(answer.nextChannel);
      })
      .catch((error: unknown) => {
        if (openGenerationRef.current !== generation) return;
        latest.current.onInstrument?.("stream.opened", {
          outcome: "failed",
          elapsedMs: Date.now() - openRequestedAtMs,
        });
        // Unreachable is not lost. The lesson keeps working on finalised turns,
        // and a later revision may open a stream successfully.
        streamIdRef.current = null;
        setOpen(false);
        if (classifyLiveFailure(error) !== "unavailable") return;
        // The lesson is still there; only its store did not answer. Ask again
        // for this same revision instead of losing live tracking until the next.
        reopenTimerRef.current = setTimeout(() => {
          reopenTimerRef.current = null;
          if (openGenerationRef.current !== generation) return;
          openedForRef.current = null;
          setReopenCount((count) => count + 1);
        }, LIVE_PAUSE.unavailableMs);
      });
  }, [input.enabled, input.reference?.sessionId, input.reference?.revision, canStartLive, lostCount, reopenCount, closeStream, setChannel]);

  useEffect(() => () => closeStream(), [closeStream]);

  const sendInterim = useCallback((chunk: InterimTurnAudio) => {
    // A chunk dropped before it was given a chunk id is traced under its turn
    // id. `correlationId` stays null: only the server's request id joins the
    // ledger, and the server does not return it.
    const skip = (skipReason: AttemptSkipReason, attemptId: string = chunk.turnId) => {
      emitAttemptTrace(latest.current.onAttemptTrace, {
        stage: "submission.skipped",
        path: "interim",
        attemptId,
        correlationId: null,
        details: { scope: chunk.scope, skipReason },
      });
    };
    const streamId = streamIdRef.current;
    const reference = latest.current.reference;
    if (!streamId || !reference || !ingest?.mutateAsync) return skip("no-stream");
    // The stream is bound to one session. A chunk is never sent pairing it
    // with another; the open effect replaces the stream for the new session.
    if (reference.sessionId !== boundSessionRef.current) return skip("stream-changed");
    // The server refuses an open chunk during a correction or a word turn.
    // Reading its own directive is how the browser knows without reasoning
    // about the lesson.
    if (!acceptsInterimAudio(directiveRef.current)) return skip("directive-refused");
    if (chunk.scope !== "ayah") return skip("not-ayah-scope");
    if (Date.now() < pausedUntilRef.current) return skip("paused-by-server");
    // One uncertain request at a time, and newer audio never leapfrogs it. The
    // next cumulative sample contains everything this one would have, so
    // dropping costs nothing; sending would ask the server a different question
    // while the answer to the last one is still unknown.
    if (inFlightRef.current || unresolvedRef.current) return skip("request-outstanding");

    const sequence = appliedSequenceRef.current + 1;
    sentCountRef.current += 1;
    const attemptId = sentCountRef.current;
    const traceId = chunkId(chunk.turnId, attemptId);
    emitAttemptTrace(latest.current.onAttemptTrace, {
      stage: "submission.eligible",
      path: "interim",
      attemptId: traceId,
      correlationId: null,
      details: {
        scope: chunk.scope,
        route: "live",
        acousticEligible: false,
        sequence,
        bytes: chunk.blob.size,
        mimeType: chunk.mimeType,
        durationMs: Math.max(0, chunk.captureEndedAtMs - chunk.captureStartedAtMs),
      },
    });
    void blobToBase64(chunk.blob)
      .then((audioBase64) => {
        // Guard again: encoding is asynchronous, and the world may have moved.
        if (streamIdRef.current !== streamId) return skip("stream-changed", traceId);
        if (latest.current.reference?.sessionId !== reference.sessionId) return skip("stream-changed", traceId);
        if (inFlightRef.current || unresolvedRef.current) return skip("request-outstanding", traceId);
        const request: UnresolvedRequest = {
          attempts: 0,
          payload: {
            session: reference,
            streamId,
            turnId: chunk.turnId,
            chunkId: chunkId(chunk.turnId, attemptId),
            sequence,
            attemptScope: "ayah",
            // Open utterance: the tracker may reach `possible-skip` from one of
            // these, and nothing more. Only a completed turn can be evaluated.
            stability: "interim",
            turnComplete: false,
            captureStartedAtMs: Math.max(0, Math.round(chunk.captureStartedAtMs)),
            captureEndedAtMs: Math.max(0, Math.round(chunk.captureEndedAtMs)),
            audioBase64,
            mimeType: chunk.mimeType,
            learningLevel: latest.current.learningLevel,
            uiLanguage: latest.current.uiLanguage,
          },
        };
        // Unknown from the moment it leaves, not from the moment it fails.
        unresolvedRef.current = request;
        attempt(request);
      })
      .catch(() => {
        // The blob could not be read. Nothing was sent, so nothing is unknown.
        skip("encode-failed", traceId);
      });
  }, [attempt, ingest]);

  return { open, directive, sendInterim, awaitingAnswer, interimAbandoned, chunkIntervalMs };
}
