import { randomUUID } from "node:crypto";
import { z } from "zod";
import { publicProcedure, router } from "./_core/trpc";
import { SUPPORTED_LANGUAGE_CODES } from "@shared/languages";
import {
  LEARNER_INTENTS,
  LIVE_TUTOR_MODES,
  TUTOR_TIMING_EVENTS,
  applyLiveTutorEvent,
  createLiveTutorSession,
  inconsistentLiveTutorTurn,
  staleLiveTutorTurn,
  type LiveTutorSession,
  type LiveTutorTurn,
  type TutorAction,
  type TutorRecitationEvidence,
} from "@shared/liveTutor";
import type { LiveWordOmittedEvent } from "@shared/liveRecitation";
import {
  TUTOR_SESSION_TTL_SECONDS,
  TutorStateUnavailableError,
  getTutorStateStore,
  resetTutorMemoryForTests,
  tutorStateKey,
  type TutorStateChange,
  type TutorStateEntry,
} from "./tutorStateStore";

export const tutorSessionReferenceSchema = z.object({
  sessionId: z.string().min(1).max(200),
  revision: z.number().int().min(0).max(1_000_000),
}).strict();

export type TutorSessionReference = z.infer<typeof tutorSessionReferenceSchema>;

type TutorRecoveryAction = {
  kind: "refresh-session";
  reason: "lost-session";
  nextChannel: "do-not-listen";
  canAdvance: false;
};

export type TutorHandoffResult =
  | {
      status: "updated" | "rejected" | "stale";
      accepted: boolean;
      session: LiveTutorSession;
      action: TutorAction;
    }
  | {
      status: "lost";
      accepted: false;
      session: null;
      action: TutorRecoveryAction;
    };

export type TrustedTutorRecitation = {
  surah: number;
  ayah: number;
  result: {
    attemptScope: TutorRecitationEvidence["scope"];
    verseFollowing: TutorRecitationEvidence["verseFollowing"];
    correctionSession: TutorRecitationEvidence["correctionSession"];
    focusedWordResult: TutorRecitationEvidence["focusedWordResult"];
  };
};

type TutorSessionLookup =
  | { status: "current"; session: LiveTutorSession }
  | { status: "stale"; handoff: TutorHandoffResult }
  | { status: "lost"; handoff: TutorHandoffResult };

const publicTutorEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("intent"), intent: z.enum(LEARNER_INTENTS) }).strict(),
  z.object({ type: z.literal("timing"), timing: z.enum(TUTOR_TIMING_EVENTS) }).strict(),
]);

const startInput = z.object({
  mode: z.enum(LIVE_TUTOR_MODES),
  surah: z.number().int().min(1).max(114),
  ayah: z.number().int().min(1).max(286),
  totalAyahs: z.number().int().min(1).max(286),
  learnerLanguage: z.enum(SUPPORTED_LANGUAGE_CODES),
}).strict().superRefine((input, ctx) => {
  if (input.ayah > input.totalAyahs) ctx.addIssue({ code: "custom", path: ["ayah"], message: "ayah_exceeds_surah_length" });
});

function sessionEntry(session: LiveTutorSession): TutorStateEntry {
  return { version: String(session.revision), payload: JSON.stringify(session) };
}

export function tutorSessionCreation(session: LiveTutorSession): TutorStateChange {
  return {
    key: tutorStateKey("session", session.sessionId),
    expect: null,
    action: { type: "set", entry: sessionEntry(session), ttlSeconds: TUTOR_SESSION_TTL_SECONDS },
  };
}

/** Requires the stored lesson to still be at the revision this one was decided from. */
export function tutorSessionChange(previous: LiveTutorSession, next: LiveTutorSession): TutorStateChange {
  return {
    key: tutorStateKey("session", previous.sessionId),
    expect: String(previous.revision),
    action: next === previous
      ? { type: "touch", ttlSeconds: TUTOR_SESSION_TTL_SECONDS }
      : { type: "set", entry: sessionEntry(next), ttlSeconds: TUTOR_SESSION_TTL_SECONDS },
  };
}

function handoff(status: "updated" | "rejected" | "stale", turn: LiveTutorTurn): TutorHandoffResult {
  return { status, ...turn };
}

function lostHandoff(): TutorHandoffResult {
  return {
    status: "lost",
    accepted: false,
    session: null,
    action: { kind: "refresh-session", reason: "lost-session", nextChannel: "do-not-listen", canAdvance: false },
  };
}

/**
 * The lesson as every server sees it. `lost` means the store answered and has no
 * such lesson; a store that did not answer throws instead.
 */
export async function getTrustedTutorSession(reference: TutorSessionReference): Promise<TutorSessionLookup> {
  const entry = await getTutorStateStore().readAndRenew(
    tutorStateKey("session", reference.sessionId),
    TUTOR_SESSION_TTL_SECONDS,
  );
  const trusted = entry ? JSON.parse(entry.payload) as LiveTutorSession : null;
  if (!trusted) return { status: "lost", handoff: lostHandoff() };
  if (trusted.revision !== reference.revision) {
    return { status: "stale", handoff: handoff("stale", staleLiveTutorTurn(trusted)) };
  }
  return { status: "current", session: trusted };
}

/**
 * Save a decided turn, or report that the lesson moved first. The live
 * correction and the finished recording may be decided at the same moment on two
 * servers; whichever saves second gets `stale` and changes nothing.
 */
async function commitTutorTurn(previous: LiveTutorSession, turn: LiveTutorTurn): Promise<TutorHandoffResult> {
  if (!turn.accepted) return handoff("rejected", turn);
  const saved = await getTutorStateStore().swap([tutorSessionChange(previous, turn.session)]);
  if (saved.ok) return handoff("updated", turn);
  return supersededTutorHandoff(previous);
}

/** The answer for a decision that lost the race to another request. */
export async function supersededTutorHandoff(reference: TutorSessionReference): Promise<TutorHandoffResult> {
  const lookup = await getTrustedTutorSession({ sessionId: reference.sessionId, revision: reference.revision });
  // Still at the revision the write expected: the entry expired and was not
  // replaced, or the store contradicts itself. Neither may be called applied.
  if (lookup.status === "current") throw new TutorStateUnavailableError();
  return lookup.handoff;
}

/**
 * The word pointer the authoritative evaluation boundary feeds to
 * followRecitation. While the learner owes the full ayah after a correction,
 * the pointer is forced to the ayah's first word: the engine resets it on the
 * word-recognised transition, but every other path into recite-ayah
 * (from-beginning and continue intents, partial retries) funnels through the
 * same boundary, and a stale pointer would let the resume-mid-ayah window
 * complete the ayah from a suffix-only attempt.
 */
export function authoritativeRecitationWordIndex(session: LiveTutorSession): number {
  return session.activeCorrection?.stage === "recite-ayah" ? 1 : session.expectedWordIndex;
}

/** Internal bridge only: no public schema accepts this evidence object. */
export function decideTutorRecitation(session: LiveTutorSession, attempt: TrustedTutorRecitation): TutorHandoffResult {
  const turn = applyLiveTutorEvent(session, recitationEvent(attempt));
  return handoff(turn.accepted ? "updated" : "rejected", turn);
}

function recitationEvent(attempt: TrustedTutorRecitation) {
  return {
    type: "recitation" as const,
    evidence: {
      scope: attempt.result.attemptScope,
      surah: attempt.surah,
      ayah: attempt.ayah,
      verseFollowing: attempt.result.verseFollowing,
      correctionSession: attempt.result.correctionSession,
      focusedWordResult: attempt.result.focusedWordResult,
    },
  };
}

export async function applyTrustedTutorRecitation(
  reference: TutorSessionReference,
  attempt: TrustedTutorRecitation,
): Promise<TutorHandoffResult> {
  const lookup = await getTrustedTutorSession(reference);
  if (lookup.status !== "current") return lookup.handoff;
  return commitTutorTurn(lookup.session, applyLiveTutorEvent(lookup.session, recitationEvent(attempt)));
}

/**
 * Internal-only bridge from deterministic live alignment into #53 correction
 * state. Decides only: the caller saves it together with the live stream.
 */
export function decideTutorLiveOmission(session: LiveTutorSession, omission: LiveWordOmittedEvent): TutorHandoffResult {
  if (
    session.activeCorrection ||
    omission.surah !== session.surah ||
    omission.ayah !== session.ayah ||
    omission.targetWordIndex < session.expectedWordIndex
  ) {
    return handoff("rejected", inconsistentLiveTutorTurn(session));
  }

  const correctionSession = {
    surah: session.surah,
    ayah: session.ayah,
    targetWordIndex: omission.targetWordIndex,
    targetArabic: omission.targetArabic,
    stage: "hear" as const,
    recognition: "not-recognised" as const,
    attemptsOnTarget: 0,
  };
  return decideTutorRecitation(session, {
    surah: session.surah,
    ayah: session.ayah,
    result: {
      attemptScope: "ayah",
      verseFollowing: {
        currentSurah: session.surah,
        currentAyah: session.ayah,
        expectedWordIndex: omission.targetWordIndex,
        lastCompletedAyah: session.lastCompletedAyah,
        state: "correcting",
        attemptsOnCurrentAyah: session.attemptsOnCurrentAyah,
        evidence: "partial",
        shouldAdvance: false,
        nextAyah: session.ayah < session.totalAyahs ? session.ayah + 1 : null,
        correctionFocus: {
          wordIndex: omission.targetWordIndex,
          expectedArabic: omission.targetArabic,
          kind: "missing",
        },
        reason: "mistake_to_correct",
      },
      correctionSession,
      focusedWordResult: null,
    },
  });
}

export async function rejectTrustedTutorRecitation(reference: TutorSessionReference): Promise<TutorHandoffResult> {
  const lookup = await getTrustedTutorSession(reference);
  if (lookup.status !== "current") return lookup.handoff;
  return handoff("rejected", inconsistentLiveTutorTurn(lookup.session));
}

export function resetLiveTutorSessionsForTests() {
  resetTutorMemoryForTests("session");
}

export const tutorRouter = router({
  start: publicProcedure.input(startInput).mutation(async ({ input }) => {
    const turn = createLiveTutorSession({ sessionId: randomUUID(), ...input });
    const created = await getTutorStateStore().swap([tutorSessionCreation(turn.session)]);
    if (!created.ok) throw new TutorStateUnavailableError();
    return turn;
  }),
  turn: publicProcedure.input(z.object({
    session: tutorSessionReferenceSchema,
    event: publicTutorEventSchema,
  }).strict()).mutation(async ({ input }) => {
    const lookup = await getTrustedTutorSession(input.session);
    if (lookup.status !== "current") return lookup.handoff;

    return commitTutorTurn(lookup.session, applyLiveTutorEvent(lookup.session, input.event));
  }),
});
