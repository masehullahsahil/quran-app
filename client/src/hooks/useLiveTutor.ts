/**
 * The one place the app talks to the tutor engine.
 *
 * Everything the Live Tutor knows lives on the server. `tutor.start` opens a
 * session; every later call names it by id and expected revision only. Since
 * #57 the browser holds a *reference* to the lesson, not a copy of it: the
 * public turn API accepts a learner intent or a timing event and nothing else,
 * and the recitation handoff runs entirely on the server through
 * `recitation.evaluateWithTutor`.
 *
 * **There is no second state machine here, and no evidence path.** This hook
 * stores the last session the server returned and sends intents. It never
 * advances a phase, chooses an action, or forms an opinion about a recitation.
 * It cannot: there is no client-side type in this file that could carry a
 * verse-following result, a correction snapshot, a recognition, or an ayah
 * completion to the tutor.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { trpc } from "@/lib/trpc";
import type { AppRouter } from "../../../server/routers";
import type {
  LearnerIntent,
  LiveTutorSession,
  TutorAction,
  TutorTimingEvent,
} from "@shared/liveTutor";
import type { SupportedLanguageCode } from "@shared/languages";

type RouterOutputs = inferRouterOutputs<AppRouter>;

/**
 * The server's own answer shape, taken from the router rather than restated.
 *
 * Typing it this way is deliberate: if the trusted contract changes again, this
 * file stops compiling instead of quietly sending the previous generation's
 * payload.
 */
export type TutorHandoff = RouterOutputs["tutor"]["turn"];
export type TutorHandoffStatus = TutorHandoff["status"];

/**
 * How long one request may hold up the next. Requests go in the order they were
 * asked for, but one that hangs must not stop the learner ending the lesson.
 */
const TURN_QUEUE_MAX_WAIT_MS = 4_000;

/** What the server needs to find the lesson: an id and the revision we saw. */
export type TutorSessionReference = { sessionId: string; revision: number };

/** Wait before asking again for a lesson that could not be opened. */
export const TUTOR_REOPEN_DELAY_MS = 5_000;

export type UseLiveTutorInput = {
  surah: number;
  ayah: number;
  totalAyahs: number;
  learnerLanguage: SupportedLanguageCode;
  /** False while the Quran content is still loading, or Study is not open. */
  enabled: boolean;
};

export type LiveTutorController = {
  /** The last trusted session and action, or null when there is no lesson. */
  turn: { session: LiveTutorSession; action: TutorAction } | null;
  /** How the server answered last: `idle` before the first answer. */
  status: "idle" | TutorHandoffStatus;
  /** True once a trusted session exists and its action is usable. */
  active: boolean;
  /** True while an intent or timing event is waiting for the server's answer. */
  busy: boolean;
  /**
   * The reference to send with a trusted recording. Null when there is no
   * session, which is exactly when Study must use its ordinary path instead.
   */
  reference: TutorSessionReference | null;
  sendIntent: (intent: LearnerIntent) => void;
  /**
   * Begin the hands-free lesson: the `start` intent, awaited.
   *
   * Resolves once the server has answered *and* the answer has been stored,
   * so a caller that needs the lesson to have actually moved before doing
   * something else can order the two — the await is the barrier that keeps
   * the live stream from binding to the revision this intent replaces. A lesson
   * left untouched past its lifetime comes back `lost`.
   * In that case the session is re-opened at the same position and the
   * intent is retried once, still within the one press. Only the final
   * outcome is stored: a `lost` the retry repairs never reaches the screen,
   * so the tutor panel does not flicker away and back mid-press. A lesson that
   * was finished is replaced the same way, because the server never restarts
   * one, and a paused lesson is resumed. Resolves null when the lesson could
   * not begin at all.
   */
  startLesson: () => Promise<TutorHandoff | null>;
  sendTiming: (timing: TutorTimingEvent) => void;
  /**
   * Take the tutor half of a `recitation.evaluateWithTutor` answer.
   *
   * The recording is evaluated and applied to the lesson in one server call, so
   * the result arrives here already decided. This stores it; it does not read
   * it, compare it, or derive anything from it.
   */
  applyHandoff: (handoff: TutorHandoff) => void;
};

export function useLiveTutor(input: UseLiveTutorInput): LiveTutorController {
  const start = trpc.tutor?.start?.useMutation?.();
  const advance = trpc.tutor?.turn?.useMutation?.();
  const [state, setState] = useState<{
    turn: { session: LiveTutorSession; action: TutorAction } | null;
    status: "idle" | TutorHandoffStatus;
  }>({ turn: null, status: "idle" });
  /**
   * The session as the server last described it.
   *
   * Kept in a ref as well as in state because a turn has to name the revision
   * the previous answer returned; reading it from state would send whatever
   * React had rendered, which is not necessarily the newest one.
   */
  const sessionRef = useRef<LiveTutorSession | null>(null);
  const openedFor = useRef<string | null>(null);
  /**
   * A lesson the server has already told us it no longer has.
   *
   * Remembered so a lost session is not reopened on the next render, which
   * would turn one honest failure into a loop of new sessions.
   */
  const lostFor = useRef<string | null>(null);
  /**
   * Set while waiting to ask again after an open failed. Without the wait the
   * effect below asks again on the very next render, and with the server's
   * lesson store down that is a request loop.
   */
  const reopenTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [, retryOpen] = useState(0);
  useEffect(() => () => { if (reopenTimer.current !== null) clearTimeout(reopenTimer.current); }, []);
  /** The last turn failed because the lesson store did not answer. */
  const unavailable = useRef(false);

  /**
   * Store what the server said.
   *
   * `updated`, `rejected` and `stale` all carry the trusted session, and all
   * three are stored as-is — a rejected turn is still the server's description
   * of the lesson, and a stale one is the server correcting us. `lost` carries
   * no session at all: the lesson is gone, so the tutor stops rather than
   * resuming a correction that no longer exists anywhere.
   */
  /**
   * Put the hook back to having no lesson.
   *
   * Written as a bail-out rather than a plain `setState` because this runs from
   * an effect that re-runs on every render: handing React a fresh object each
   * time would make it re-render, re-run the effect, and never stop.
   */
  const clear = useCallback(() => {
    setState((current) => (current.turn === null && current.status === "idle" ? current : { turn: null, status: "idle" }));
  }, []);

  /** The lesson the learner pressed Finish on. Start opens another. */
  const finished = useRef<string | null>(null);
  /** The lesson being replaced: a late answer about it no longer matters. */
  const replaced = useRef<string | null>(null);

  const remember = useCallback((handoff: TutorHandoff) => {
    if (handoff.session && handoff.session.sessionId === replaced.current) return;
    if (handoff.status === "lost") {
      lostFor.current = openedFor.current;
      sessionRef.current = null;
      setState({ turn: null, status: "lost" });
      return;
    }
    // Answers can arrive out of order: a recording's review that took longer
    // than the Pause pressed after it, or one for a lesson since replaced. The
    // newest description of the current lesson is the one that stands.
    const held = sessionRef.current;
    if (held && (held.sessionId !== handoff.session.sessionId || held.revision > handoff.session.revision)) return;
    sessionRef.current = handoff.session;
    setState({ turn: { session: handoff.session, action: handoff.action }, status: handoff.status });
  }, []);

  // One session per lesson. Moving to another ayah by hand is another lesson
  // and opens one; being *moved* by the server is the same lesson continuing,
  // so a session already teaching this exact position is adopted, never
  // replaced. Reopening it there would throw away the advancement that just
  // happened.
  useEffect(() => {
    const key = `${input.surah}:${input.ayah}:${input.learnerLanguage}`;
    if (!input.enabled || !start) {
      if (!input.enabled) {
        openedFor.current = null;
        lostFor.current = null;
        sessionRef.current = null;
        clear();
      }
      return;
    }
    if (openedFor.current === key || lostFor.current === key) return;
    const live = sessionRef.current;
    if (live && live.surah === input.surah && live.ayah === input.ayah && live.learnerLanguage === input.learnerLanguage) {
      openedFor.current = key;
      return;
    }
    openedFor.current = key;
    sessionRef.current = null;
    clear();

    // Wrapped: a client that does not return a promise here must not take the
    // page down with it. Study without a tutor is a working screen.
    void Promise.resolve(
      start.mutateAsync({
        mode: "guided-recitation",
        surah: input.surah,
        ayah: input.ayah,
        totalAyahs: input.totalAyahs,
        learnerLanguage: input.learnerLanguage,
      }),
    )
      .then((next) => {
        if (!next) return;
        sessionRef.current = next.session;
        setState({ turn: { session: next.session, action: next.action }, status: "updated" });
      })
      // A tutor that cannot be reached is not an error a learner should read;
      // Study falls back to the surfaces it had before, which still work.
      .catch(() => {
        if (openedFor.current !== key || sessionRef.current) return;
        if (reopenTimer.current !== null) clearTimeout(reopenTimer.current);
        reopenTimer.current = setTimeout(() => {
          reopenTimer.current = null;
          if (openedFor.current !== key || sessionRef.current) return;
          openedFor.current = null;
          retryOpen((count) => count + 1);
        }, TUTOR_REOPEN_DELAY_MS);
      });
  }, [input.enabled, input.surah, input.ayah, input.totalAyahs, input.learnerLanguage, start, remember, clear]);

  /**
   * Send one event and return whatever the server answered, without storing
   * anything.
   *
   * `send` below is the storing variant. `startLesson` needs the raw answer
   * so a `lost` it is about to repair never touches the screen.
   */
  const sendOnce = useCallback(
    async (event: PublicTutorEvent): Promise<TutorHandoff | null> => {
      const session = sessionRef.current;
      unavailable.current = false;
      if (!session || !advance?.mutateAsync) return null;
      const answer = await advance
        .mutateAsync({
          // Reference only. The lesson itself is the server's, and this is all
          // it will accept.
          session: { sessionId: session.sessionId, revision: session.revision },
          event,
        })
        // A failed turn is not a failed lesson: the caller decides what a
        // null answer means, and the last known state stands untouched.
        .catch((error: unknown) => {
          unavailable.current =
            (error as { data?: { code?: unknown } } | null)?.data?.code === "SERVICE_UNAVAILABLE";
          return null;
        });
      // `lost` names no lesson. Arriving late, about one that has since been
      // replaced, it says nothing about the lesson open now and must not end it.
      if (answer?.status === "lost" && sessionRef.current?.sessionId !== session.sessionId) return null;
      return answer;
    },
    [advance],
  );

  /**
   * One request at a time, in the order they were asked for.
   *
   * Each names the revision the one before it produced. Sent together, a Pause
   * and the Carry on pressed straight after it name the same revision, the
   * second is refused as stale, and the lesson stays paused for a learner who
   * is already reciting. A `stale` answer also means something else moved the
   * lesson first — a live correction, a review — and what the learner pressed
   * still stands, so an intent is asked once more against where it is now.
   *
   * Unless something newer has gone out since. A request that hangs is only
   * waited for so long, and a delayed Finish asked again after the Start that
   * followed it would stop the lesson the learner has just started.
   *
   * For the same reason a request that hangs stops counting as `busy` and stops
   * holding the queue: everything that repairs a lost press waits for `busy` to
   * clear, and would otherwise wait for an answer that never comes.
   */
  const queue = useRef<Promise<unknown> | null>(null);
  const waiting = useRef(0);
  const lastSent = useRef(0);
  const [busy, setBusy] = useState(false);
  const sendRaw = useCallback(
    async (event: PublicTutorEvent): Promise<TutorHandoff | null> => {
      const ahead = queue.current;
      // What was pressed is about the lesson on screen when it was pressed. A
      // Finish that waited its turn must not end the lesson started after it.
      const about = sessionRef.current?.sessionId;
      let mine: Promise<TutorHandoff | null> | null = null;
      let stalled: ReturnType<typeof setTimeout> | undefined;
      let counted = true;
      const release = () => {
        clearTimeout(stalled);
        if (!counted) return;
        counted = false;
        waiting.current -= 1;
        if (waiting.current === 0) setBusy(false);
        if (queue.current === mine) queue.current = null;
      };
      const run = async () => {
        if (ahead) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([ahead, new Promise((resolve) => { timer = setTimeout(resolve, TURN_QUEUE_MAX_WAIT_MS); })]);
          clearTimeout(timer);
        }
        if (about !== undefined && sessionRef.current?.sessionId !== about) return null;
        const sent = (lastSent.current += 1);
        stalled = setTimeout(release, TURN_QUEUE_MAX_WAIT_MS);
        const answer = await sendOnce(event);
        if (answer?.status !== "stale" || event.type !== "intent" || sent !== lastSent.current) return answer;
        if (sessionRef.current?.sessionId !== answer.session.sessionId) return answer;
        sessionRef.current = answer.session;
        return (await sendOnce(event)) ?? answer;
      };
      waiting.current += 1;
      setBusy(true);
      mine = run().then((answer) => {
        // Before the next request in the queue names a revision.
        const held = sessionRef.current;
        if (answer?.session && held?.sessionId === answer.session.sessionId && held.revision < answer.session.revision) {
          sessionRef.current = answer.session;
        }
        return answer;
      }).finally(release);
      queue.current = mine;
      return mine;
    },
    [sendOnce],
  );

  /**
   * Send one event and store whatever the server answers.
   *
   * Returns the promise rather than swallowing it, so a caller that needs to
   * wait can. `sendIntent` and `sendTiming` still ignore it, which is right for
   * every caller that only needs the lesson to move eventually.
   */
  const send = useCallback(
    (event: PublicTutorEvent): Promise<TutorHandoff | null> =>
      sendRaw(event).then((handoff) => {
        if (!handoff) return null;
        // Stored before the promise resolves, so anything awaiting this is
        // guaranteed to see the new revision rather than racing it.
        remember(handoff);
        return handoff;
      }),
    [sendRaw, remember],
  );

  const inputRef = useRef(input);
  inputRef.current = input;

  /**
   * Open a fresh session at the position the hook was given, replacing
   * whatever it held.
   *
   * The repair path for a server that no longer has the lesson. The key is
   * claimed *before* the first await: the open effect watches the same
   * guards, and a render landing between the guards being touched and the
   * new session being stored would otherwise open a second session behind
   * this call. The old turn stays on screen until the new one lands, so the
   * panel never flickers through an empty state mid-press.
   *
   * Resolves null when there is no lesson to open (Study not on screen) or
   * the server could not be reached; the claim is released then, so the open
   * effect may try again on a later render the way it already does when the
   * first open fails.
   */
  const reopenSession = useCallback(async (): Promise<LiveTutorSession | null> => {
    const current = inputRef.current;
    if (!current.enabled || !start?.mutateAsync) return null;
    const key = `${current.surah}:${current.ayah}:${current.learnerLanguage}`;
    lostFor.current = null;
    openedFor.current = key;
    replaced.current = sessionRef.current?.sessionId ?? null;
    sessionRef.current = null;
    // Requests about the lesson being replaced do not hold up the new one.
    queue.current = null;
    try {
      const next = await start.mutateAsync({
        mode: "guided-recitation",
        surah: current.surah,
        ayah: current.ayah,
        totalAyahs: current.totalAyahs,
        learnerLanguage: current.learnerLanguage,
      });
      if (!next) {
        openedFor.current = null;
        return null;
      }
      sessionRef.current = next.session;
      setState({ turn: { session: next.session, action: next.action }, status: "updated" });
      return next.session;
    } catch {
      openedFor.current = null;
      return null;
    }
  }, [start]);

  /**
   * Begin the hands-free lesson, repairing an expired one on the way.
   *
   * A `lost` (or missing) answer to the `start` intent is retried once
   * against a freshly re-opened session at the same position; anything else
   * is stored and returned as it arrived. Only the final outcome is
   * remembered, so a repaired `lost` never unmounts the tutor panel.
   */
  const startLesson = useCallback(async (): Promise<TutorHandoff | null> => {
    const event: PublicTutorEvent = { type: "intent", intent: "start" };
    // Known to be over, so not asked. Asking first, and waiting for the Finish
    // before it, was five requests in a row: on a phone, seconds of an open
    // microphone and "Stopped for now", with nothing listening.
    const held = sessionRef.current;
    if (held && (held.sessionId === finished.current || held.phase === "stopped" || held.phase === "completed")) {
      if (!await reopenSession()) return null;
      const fresh = await sendRaw(event);
      if (fresh) remember(fresh);
      return fresh;
    }
    const first = await sendRaw(event);
    // The server never restarts a finished lesson: it answers Start with "this
    // is over". Listening to that lesson would hear nothing, so another is
    // opened at the same ayah, as for a lost one.
    const phase = first?.session?.phase;
    const over = phase === "stopped" || phase === "completed";
    if (first && phase === "paused") {
      remember(first);
      const resumed = await sendRaw({ type: "intent", intent: "resume" });
      if (resumed) remember(resumed);
      return resumed;
    }
    if (first && first.status !== "lost" && !over) {
      remember(first);
      return first;
    }
    // The lesson is still in the store, which is not answering. Opening another
    // would throw away the learner's place in this one.
    if (unavailable.current) return null;
    const session = await reopenSession();
    if (!session) {
      // Nothing to repair with. The loss is stored now, and the lesson ends
      // the way it always has when the tutor is unreachable.
      if (first) remember(first);
      return over ? null : first;
    }
    const second = await sendRaw(event);
    if (second) remember(second);
    else if (first && !over) remember(first);
    return second ?? (over ? null : first);
  }, [sendRaw, reopenSession, remember]);

  const session = state.turn?.session ?? null;
  return {
    turn: state.turn,
    status: state.status,
    active: state.turn !== null,
    busy,
    reference: session ? { sessionId: session.sessionId, revision: session.revision } : null,
    sendIntent: useCallback((intent: LearnerIntent) => {
      if (intent === "stop") finished.current = sessionRef.current?.sessionId ?? null;
      void send({ type: "intent", intent });
    }, [send]),
    startLesson,
    sendTiming: useCallback((timing: TutorTimingEvent) => { void send({ type: "timing", timing }); }, [send]),
    applyHandoff: remember,
  };
}

/**
 * Everything a browser may send to `tutor.turn`.
 *
 * This union is the whole public surface since #57. There is no recitation
 * variant, here or on the server.
 */
type PublicTutorEvent =
  | { type: "intent"; intent: LearnerIntent }
  | { type: "timing"; timing: TutorTimingEvent };
