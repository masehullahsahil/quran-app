import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { TrpcContext } from "./_core/context";
import { RateLimitedCause, publicProcedure, router } from "./_core/trpc";
import { transcribeAudio, summarizeTranscriptionFailure, summarizeWhisperResponse } from "./_core/voiceTranscription";
import { ENV } from "./_core/env";
import { MAX_AUDIO_BASE64_LENGTH, MAX_AUDIO_BYTES, formatMegabytes } from "@shared/recording";
import { LEARNING_LEVELS, getLearningCoachPlan, type LearningLevel } from "@shared/learningPath";
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguageCode } from "@shared/languages";
import { coachText, resolveCoachTextRef, type CoachTextRef } from "./coachLocale";
import { getQuranAyahContext } from "./quranApi";
import { assessRecitationTranscript, hasArabicScript, tokenizeArabic } from "./recitation";
import { VERSE_FOLLOWING_STATES, createVerseFollowingPosition, followRecitation, type VerseFollowingPosition, type VerseFollowingReason, type VerseFollowingResult } from "@shared/verseFollowing";
import { evaluateQuranAwareAudio } from "./quranEvaluator";
import { EMPTY_QURAN_AWARE_REVIEW } from "@shared/quranEvaluation";
import { RECITATION_ATTEMPT_SCOPES, type CorrectionSessionSnapshot, type FocusedWordResult, type TargetRecognition } from "@shared/wordCorrection";
import { evaluateFocusedWordTranscript, validateCorrectionTarget, type ValidatedCorrectionTarget } from "./focusedWordEvaluation";
import { checkLiveRecitationRateLimit, checkRecitationEvaluateRateLimit, liveChunkIntervalMs, logRecitationRateLimit } from "./recitationRateLimit";
import { isStorageConfigured, storagePut } from "./storage";
import { ingestRecitationChunk } from "./recitationSession";
import { applyTrustedTutorRecitation, authoritativeRecitationWordIndex, decideTutorLiveOmission, decideTutorRecitation, getTrustedTutorSession, rejectTrustedTutorRecitation, supersededTutorHandoff, tutorSessionReferenceSchema, type TutorHandoffResult } from "./tutorRouter";
import type { LiveTutorSession, TutorRecitationOutcome } from "@shared/liveTutor";
import { recitationOutcome } from "@shared/liveTutor";
import { abortContinuousTutorInput, commitContinuousTutorInput, liveTiming, reserveContinuousTutorInput, startContinuousTutorStream } from "./continuousTutor";
import { createLiveQuranTracker, updateLiveQuranTracker } from "./liveRecitationTracker";
import { activeValidationRunFromCtx, createValidationAttemptScope, observeFinalRecitationFailure, observeFinalRecitationResult, observeLiveRouterFailure, observeLiveRouterResult, recordAttemptAcoustic, type ValidationAttemptScope } from "./validation/liveObservation";
import { beginLiveStage, endLiveStage, evaluatorStageOutcome } from "./validation/liveStageTiming";
import type { LiveAudioTiming, LiveInputAcknowledgement, LiveListeningDirective, LiveWordOmittedEvent } from "@shared/liveRecitation";

// Long enough for al-Baqarah 2:282, the longest ayah in the Quran, which runs
// past 1,600 characters once Uthmani diacritics are counted. The old limit fit
// al-Fatiha and would have rejected the review request for a handful of ayahs
// now that any surah can be selected.
const MAX_AYAH_CHARS = 4000;
const BASE64_AUDIO = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeRecitationAudio(audioBase64: string): { rawBase64: string; audioBuffer: Buffer } {
  const rawBase64 = audioBase64.includes(",")
    ? audioBase64.slice(audioBase64.indexOf(",") + 1)
    : audioBase64;
  if (!BASE64_AUDIO.test(rawBase64) || rawBase64.length % 4 !== 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "The recording could not be read. Please record again." });
  }
  const audioBuffer = Buffer.from(rawBase64, "base64");
  if (!audioBuffer.length) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "The recording was empty. Please record again." });
  }
  if (audioBuffer.length > MAX_AUDIO_BYTES) {
    throw new TRPCError({
      code: "PAYLOAD_TOO_LARGE",
      message: `That recording is ${formatMegabytes(audioBuffer.length)} MB. Please record a clip under ${formatMegabytes(MAX_AUDIO_BYTES)} MB — one ayah at a calm pace is well within it.`,
    });
  }
  return { rawBase64, audioBuffer };
}

async function enforceRecitationRateLimit(
  ctx: TrpcContext,
  check = checkRecitationEvaluateRateLimit,
) {
  let rateLimit;
  try {
    rateLimit = await check(ctx);
  } catch (error) {
    console.warn("[recitation] evaluate rate-limit store unavailable", {
      store: "redis",
      message: error instanceof Error ? error.message : "unknown error",
    });
    // Still refused, so spend stays capped, but it is the service that is
    // unavailable: the learner did not make too many attempts.
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "Recitation review is temporarily unavailable. Please try again in a minute.",
      cause: error,
    });
  }
  if (!rateLimit.allowed) {
    logRecitationRateLimit(rateLimit);
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: `Too many recitation reviews. Please wait ${rateLimit.retryAfterSeconds} seconds and try again.`,
      cause: new RateLimitedCause(rateLimit.retryAfterSeconds),
    });
  }
}

// Everything the verse-following tracker needs is optional: a client that only
// wants a word review keeps working, and the tracker then reports on this ayah
// alone. `previousAyahArabic`/`nextAyahArabic` let the same transcript be
// aligned against the neighbours, which is how the tracker recognises a repeated
// previous ayah or a next ayah started early.
const verseFollowingInput = z.object({
  expectedWordIndex: z.number().int().min(1).max(1000).default(1),
  lastCompletedAyah: z.number().int().min(1).max(286).nullable().default(null),
  state: z.enum(VERSE_FOLLOWING_STATES).default("following"),
  attemptsOnCurrentAyah: z.number().int().min(0).max(1000).default(0),
});

const correctionTargetInput = z.object({
  surah: z.number().int().min(1).max(114),
  ayah: z.number().int().min(1).max(286),
  targetWordIndex: z.number().int().min(1).max(1000),
  expectedArabic: z.string().min(1).max(MAX_AYAH_CHARS),
  attemptsOnTarget: z.number().int().min(0).max(1000).optional(),
});

const recitationInput = z.object({
  expectedArabic: z.string().min(1).max(MAX_AYAH_CHARS),
  audioBase64: z.string().min(20).max(MAX_AUDIO_BASE64_LENGTH),
  mimeType: z.enum(["audio/webm", "audio/ogg", "audio/wav", "audio/mpeg", "audio/mp4"]),
  surah: z.number().int().min(1).max(114),
  ayah: z.number().int().min(1).max(286),
  learningLevel: z.enum(LEARNING_LEVELS).default("qaida"),
  /**
   * The learner's interface language, so the coach's encouragement can be in it.
   * Wording only: the teaching action, the word to return to and whether the
   * learner may advance are decided before this is used and are not affected
   * by it. An unknown code falls back to English.
   */
  uiLanguage: z.enum(SUPPORTED_LANGUAGE_CODES).default("en"),
  totalAyahs: z.number().int().min(1).max(286).optional(),
  previousAyahArabic: z.string().max(MAX_AYAH_CHARS).optional(),
  nextAyahArabic: z.string().max(MAX_AYAH_CHARS).optional(),
  position: verseFollowingInput.optional(),
  attemptScope: z.enum(RECITATION_ATTEMPT_SCOPES).default("ayah"),
  correctionTarget: correctionTargetInput.optional(),
});

type RecitationEvaluationInput = z.output<typeof recitationInput>;

const tutorRecitationAttemptInput = recitationInput.pick({
  audioBase64: true,
  mimeType: true,
  learningLevel: true,
  uiLanguage: true,
  attemptScope: true,
}).strict();

const tutorRecitationInput = z.object({
  session: tutorSessionReferenceSchema,
  attempt: tutorRecitationAttemptInput,
}).strict();

const liveTutorStartInput = z.object({
  session: tutorSessionReferenceSchema,
}).strict();

const liveTutorAudioInput = z.object({
  session: tutorSessionReferenceSchema,
  streamId: z.string().uuid(),
  turnId: z.string().min(1).max(200),
  chunkId: z.string().min(1).max(200),
  sequence: z.number().int().min(1).max(1_000_000),
  attemptScope: z.enum(RECITATION_ATTEMPT_SCOPES),
  stability: z.enum(["interim", "final"]),
  turnComplete: z.boolean(),
  captureStartedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  captureEndedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  audioBase64: z.string().min(20).max(MAX_AUDIO_BASE64_LENGTH),
  mimeType: z.enum(["audio/webm", "audio/ogg", "audio/wav", "audio/mpeg", "audio/mp4"]),
  learningLevel: z.enum(LEARNING_LEVELS).default("qaida"),
  uiLanguage: z.enum(SUPPORTED_LANGUAGE_CODES).default("en"),
}).strict().superRefine((input, ctx) => {
  if (input.captureEndedAtMs < input.captureStartedAtMs) {
    ctx.addIssue({ code: "custom", path: ["captureEndedAtMs"], message: "Capture end precedes its start" });
  }
  if (input.turnComplete && input.stability !== "final") {
    ctx.addIssue({ code: "custom", path: ["stability"], message: "A completed turn must be final" });
  }
  if (input.attemptScope === "word" && !input.turnComplete) {
    ctx.addIssue({ code: "custom", path: ["turnComplete"], message: "Focused word audio must be evaluated as a completed turn" });
  }
});

const correctionFocusInput = z.object({
  wordIndex: z.number().int().min(1).max(1000),
  expectedArabic: z.string(),
  kind: z.enum(["missing", "review"]),
}).nullable();

const recitationSessionInput = z.object({
  sessionId: z.string().min(1).max(200),
  surah: z.number().int().min(1).max(114),
  currentAyah: z.number().int().min(1).max(286),
  expectedWordIndex: z.number().int().min(1).max(1000),
  lastCompletedAyah: z.number().int().min(1).max(286).nullable(),
  trackerState: z.enum(VERSE_FOLLOWING_STATES),
  attemptsOnCurrentAyah: z.number().int().min(0).max(1000),
  chunkCount: z.number().int().min(0).max(10000),
  lastAcceptedTranscriptSegment: z.string().max(MAX_AYAH_CHARS),
  recentCorrectionFocus: correctionFocusInput,
  currentAyahTranscript: z.string().max(MAX_AYAH_CHARS * 2),
  processedChunkIds: z.array(z.string().min(1).max(200)).max(32),
});

const recitationChunkInput = z.object({
  session: recitationSessionInput,
  expectedAyahArabic: z.string().min(1).max(MAX_AYAH_CHARS),
  transcriptChunk: z.string().max(MAX_AYAH_CHARS),
  stability: z.enum(["interim", "final"]),
  totalAyahs: z.number().int().min(1).max(286),
  previousAyahArabic: z.string().max(MAX_AYAH_CHARS).optional(),
  nextAyahArabic: z.string().max(MAX_AYAH_CHARS).optional(),
  chunkId: z.string().min(1).max(200).optional(),
});


/**
 * Wording only.
 *
 * The coach model phrases encouragement around a decision that has already been
 * made deterministically. It never chooses what the learner should do next: the
 * teaching action, the word to return to, and whether the learner may move on
 * come from the alignment, the verse-following tracker and the decision engine
 * in shared/teacherDecision.ts, and the Study view takes its one instruction
 * from there. These three fields are shown in Teacher notes, never as the
 * primary instruction — see docs/ai-teacher-decisions.md.
 */
type CoachSummary = {
  encouragement: string;
  nextStep: string;
  spokenGuidance: string;
  /**
   * The key reference the coaching voice speaks. Speech is key-only: the
   * client resolves this with its locale pack (browser voice) or sends it to
   * the neural endpoint, which resolves it server-side. No text is ever sent
   * to a synthesiser, so Quran text structurally cannot enter speech.
   */
  spokenGuidanceKey: CoachTextRef;
};

/**
 * Deterministic coach feedback, fully locale-backed.
 *
 * Every sentence comes from a locale key resolved in the learner's language.
 * There is deliberately no model-generated prose here: learner-facing Tutor
 * feedback must come from locale keys in all five languages, and a prompt
 * asking a model to "reply in Urdu" is not that guarantee. The feedback is
 * derived from authoritative outcomes — score, the alignment's next step,
 * level — and the alignment never chooses a language; it hands over key
 * references that are resolved here, where `uiLanguage` is known.
 */
function createCoachSummary(input: {
  score: number;
  fallbackNextStep: CoachTextRef;
  learningLevel: LearningLevel;
  uiLanguage: SupportedLanguageCode;
}): CoachSummary {
  const language = input.uiLanguage;
  // The deterministic feedback is fully locale-backed: every sentence comes
  // from a key in the learner's language. The alignment never chooses a
  // language; it hands over key references and they are resolved here.
  //
  // Speech params are key references, not resolved strings: `nextStep` names
  // a key on SPEAKABLE_COACH_PARAM_KEYS, so there is no string-typed slot for
  // Quran text to enter through. The display strings below are resolved here
  // for the screen; the voice resolves the same keys independently.
  const afterRecordingCueKey = `plan.${input.learningLevel}.afterRecordingCue` as const;
  const perfect = input.score === 100;
  const spokenGuidanceKey: CoachTextRef = perfect
    ? { key: "feedback.coachPerfectSpoken", params: { nextStep: { key: afterRecordingCueKey } } }
    : { key: "feedback.coachGoodSpoken", params: { nextStep: input.fallbackNextStep } };
  return {
    encouragement: coachText(
      language,
      perfect ? "feedback.coachPerfectEncouragement" : "feedback.coachGoodEncouragement",
    ),
    nextStep: perfect
      ? coachText(language, afterRecordingCueKey)
      : resolveCoachTextRef(language, input.fallbackNextStep),
    spokenGuidance: resolveCoachTextRef(language, spokenGuidanceKey),
    spokenGuidanceKey,
  };
}

function focusedVerseFollowing(input: {
  surah: number;
  ayah: number;
  totalAyahs: number;
  position: VerseFollowingPosition;
  target: ValidatedCorrectionTarget | null;
  recognition: TargetRecognition;
}): VerseFollowingResult {
  const wordIndex = input.target?.targetWordIndex ?? input.position.expectedWordIndex;
  const reason = input.recognition === "not-recognised"
    ? "mistake_to_correct" as const
    : input.recognition === "recognised"
      ? "partial_progress" as const
      : "too_little_evidence" as const;

  return {
    currentSurah: input.surah,
    currentAyah: input.ayah,
    expectedWordIndex: wordIndex,
    lastCompletedAyah: input.position.lastCompletedAyah,
    state: "correcting",
    attemptsOnCurrentAyah: input.position.attemptsOnCurrentAyah,
    evidence: input.recognition === "unknown" ? "none" : "partial",
    shouldAdvance: false,
    nextAyah: input.ayah < input.totalAyahs ? input.ayah + 1 : null,
    correctionFocus: input.recognition === "not-recognised" && input.target
      ? { wordIndex, expectedArabic: input.target.canonicalArabic, kind: "review" }
      : null,
    reason,
  };
}

function withNextStep<T extends object>(review: T, language: SupportedLanguageCode, nextStep: CoachTextRef) {
  const sentence = resolveCoachTextRef(language, nextStep);
  return { ...review, fallbackNextStep: nextStep, nextStep: sentence, spokenGuidance: sentence, spokenGuidanceKey: nextStep };
}

function focusedCorrectionSession(
  target: ValidatedCorrectionTarget,
  recognition: TargetRecognition,
): CorrectionSessionSnapshot {
  return {
    surah: target.surah,
    ayah: target.ayah,
    targetWordIndex: target.targetWordIndex,
    targetArabic: target.canonicalArabic,
    stage: recognition === "recognised" ? "recite-ayah" : "say-word",
    recognition,
    attemptsOnTarget: (target.attemptsOnTarget ?? 0) + 1,
  };
}

function ayahCorrectionSession(verseFollowing: VerseFollowingResult): CorrectionSessionSnapshot | null {
  const focus = verseFollowing.reason === "mistake_to_correct" ? verseFollowing.correctionFocus : null;
  if (!focus) return null;
  return {
    surah: verseFollowing.currentSurah,
    ayah: verseFollowing.currentAyah,
    targetWordIndex: focus.wordIndex,
    targetArabic: focus.expectedArabic,
    stage: "hear",
    recognition: "not-recognised",
    attemptsOnTarget: 0,
  };
}

async function trustedTutorRecitationInput(
  session: LiveTutorSession,
  attempt: z.output<typeof tutorRecitationAttemptInput>,
): Promise<RecitationEvaluationInput | null> {
  if (session.phase === "paused" || session.phase === "completed" || session.phase === "stopped") return null;
  const expectedScope = session.activeCorrection?.stage === "recite-ayah" ? "ayah"
    : session.activeCorrection ? "word"
      : "ayah";
  if (attempt.attemptScope !== expectedScope) return null;

  const context = await getQuranAyahContext(session.surah, session.ayah);
  if (context.totalAyahs !== session.totalAyahs) return null;

  return {
    ...attempt,
    expectedArabic: context.expectedArabic,
    surah: session.surah,
    ayah: session.ayah,
    totalAyahs: context.totalAyahs,
    previousAyahArabic: context.previousAyahArabic ?? undefined,
    nextAyahArabic: context.nextAyahArabic ?? undefined,
    position: {
      // Forced through the exported boundary below so every path into the
      // full-ayah correction stage is measured from the ayah's first word.
      // Defense in depth for the product rule: a one-word correction never
      // completes the ayah.
      expectedWordIndex: authoritativeRecitationWordIndex(session),
      lastCompletedAyah: session.lastCompletedAyah,
      state: session.activeCorrection ? "correcting" : "following",
      attemptsOnCurrentAyah: session.attemptsOnCurrentAyah,
    },
    correctionTarget: attempt.attemptScope === "word" && session.activeCorrection
      ? {
          surah: session.activeCorrection.surah,
          ayah: session.activeCorrection.ayah,
          targetWordIndex: session.activeCorrection.targetWordIndex,
          expectedArabic: session.activeCorrection.targetArabic,
          attemptsOnTarget: session.activeCorrection.attemptsOnTarget,
        }
      : undefined,
  };
}

/**
 * The single authoritative outcome for one tutor turn, attached server-side so
 * the panel, Tutor speech, Teacher Notes, progression, and the evaluator
 * display all derive from the same verdict instead of re-interpreting the
 * evidence independently. Null means "no verdict" (lost/stale/rejected turn):
 * surfaces must show the attempt as not applied, never a stale success.
 */
function tutorOutcome(
  tutor: TutorHandoffResult,
  verseFollowingReason: VerseFollowingReason | null = null,
): TutorRecitationOutcome | null {
  if (tutor.status === "lost" || tutor.session === null) return null;
  return recitationOutcome(
    { session: tutor.session, action: tutor.action, accepted: tutor.accepted },
    verseFollowingReason,
  );
}

/**
 * The tRPC context inside an observed procedure. `validationAttempt` is set by
 * the observation middleware only during an active staff validation run.
 */
type ValidationAwareContext = TrpcContext & { validationAttempt?: ValidationAttemptScope };

/**
 * Live-router validation observation (real-device validation plan, Wave 0).
 *
 * Wraps `recitation.startLive` / `recitation.ingestLiveAudio` so their
 * responses are recorded into the active validation run's ledger: server-held
 * position checkpoints, exact correction decisions, and playback-directive
 * evidence for ECHO-01. Observation-only and guarded by an active run — with
 * no active validation run this is a plain pass-through and router behavior
 * is unchanged.
 */
const observedLiveProcedure = publicProcedure.use(async ({ ctx, path, next, getRawInput }) => {
  const run = activeValidationRunFromCtx(ctx);
  if (!run) return next();
  const validationAttempt = createValidationAttemptScope(ctx, path, await getRawInput().catch(() => null));
  const result = await next({ ctx: { validationAttempt } });
  // tRPC v11 middlewares receive the procedure result envelope; the actual
  // response payload is `data`. A failure (`ok: false`) has no response to
  // observe; only its stage timing and stable error code are recorded.
  const observeOptions = {
    correlationId: validationAttempt.correlationId,
    attemptId: validationAttempt.attemptId,
    acoustic: validationAttempt.acoustic,
    startedAt: validationAttempt.startedAt,
    evidenceReadyAt: validationAttempt.evidenceReadyAt,
    liveStages: validationAttempt.liveStages,
  };
  if (result.ok) observeLiveRouterResult(run, path, result.data, observeOptions);
  else observeLiveRouterFailure(run, path, result.error, observeOptions);
  return result;
});

/**
 * Finalized recitation observation. Unlike the live-stream observer, this
 * records one terminal event per request so a client attempt can be joined to
 * the exact server request that did (or did not) reach the shadow evaluator.
 */
const observedFinalRecitationProcedure = publicProcedure.use(async ({ ctx, path, next, getRawInput }) => {
  const run = activeValidationRunFromCtx(ctx);
  if (!run) return next();
  const validationAttempt = createValidationAttemptScope(ctx, path, await getRawInput().catch(() => null));
  const result = await next({ ctx: { validationAttempt } });
  const observeOptions = {
    correlationId: validationAttempt.correlationId,
    attemptId: validationAttempt.attemptId,
    acoustic: validationAttempt.acoustic,
    startedAt: validationAttempt.startedAt,
    evidenceReadyAt: validationAttempt.evidenceReadyAt,
  };
  if (result.ok) observeFinalRecitationResult(run, path, result.data, observeOptions);
  else observeFinalRecitationFailure(run, path, result.error, observeOptions);
  return result;
});

/**
 * Returns the genuine server request ID only during an active staff validation
 * run. Ordinary app responses remain unchanged, including in Production.
 */
function withValidationCorrelation<T extends Record<string, unknown>>(
  ctx: ValidationAwareContext,
  payload: T,
): T & { validationCorrelationId?: string; validationAttemptId?: string } {
  const scope = activeValidationRunFromCtx(ctx) ? ctx.validationAttempt : undefined;
  if (!scope) return payload;
  return {
    ...payload,
    ...(scope.correlationId ? { validationCorrelationId: scope.correlationId } : {}),
    validationAttemptId: scope.attemptId,
  };
}


export const recitationRouter = (() => {
  const evaluateRecitationAttempt = async ({ ctx, input }: {
    ctx: ValidationAwareContext;
    input: RecitationEvaluationInput;
  }) => {
    const learningPlan = getLearningCoachPlan(input.learningLevel);
    const learningPlanResult = {
      level: learningPlan.level,
      title: learningPlan.title,
      focus: learningPlan.focus,
      practiceLoop: learningPlan.practiceLoop,
      boundary: learningPlan.boundary,
    };
    // The tracker never advances past the end of the surah. Without a
    // `totalAyahs` from the client there is no end to know, so assume one more
    // ayah exists: reporting "surah complete" from a guess would be worse than
    // reporting a next ayah the client already knows how to bound.
    const totalAyahs = input.totalAyahs ?? input.ayah + 1;
    const position: VerseFollowingPosition = {
      ...createVerseFollowingPosition(input.surah, input.ayah),
      ...(input.position ?? {}),
    };
    const focusedTarget = input.attemptScope === "word"
      ? validateCorrectionTarget({
          expectedArabic: input.expectedArabic,
          surah: input.surah,
          ayah: input.ayah,
          target: input.correctionTarget,
        })
      : null;

    // A focused request without the exact canonical target is stale or
    // malformed. Fail closed before transcription, storage, acoustic review,
    // or any alignment against a different word.
    if (input.attemptScope === "word" && !focusedTarget) {
      const focusedWordResult: FocusedWordResult = { recognition: "unknown", reason: "invalid_target" };
      return {
        attemptScope: input.attemptScope,
        recitationScoreScope: "none" as const,
        focusedWordResult,
        correctionSession: null,
        verseFollowing: focusedVerseFollowing({
          surah: input.surah,
          ayah: input.ayah,
          totalAyahs,
          position,
          target: null,
          recognition: "unknown",
        }),
        expectedWords: [],
        extraWords: [],
        matchedCount: 0,
        totalWords: 0,
        score: 0,
        corrections: [],
        fallbackNextStep: { key: "feedback.focusedInvalidNextStep" },
        transcript: "",
        encouragement: coachText(input.uiLanguage, "feedback.focusedInvalidEncouragement"),
        nextStep: coachText(input.uiLanguage, "feedback.focusedInvalidNextStep"),
        spokenGuidance: coachText(input.uiLanguage, "feedback.focusedInvalidSpoken"),
        spokenGuidanceKey: { key: "feedback.focusedInvalidSpoken" },
        wordReviewAvailable: false,
        reviewStatus: "unavailable" as const,
        reviewMessage: null,
        reviewMessageCode: "focused_target_invalid" as const,
        quranAwareReview: EMPTY_QURAN_AWARE_REVIEW,
        learningPlan: learningPlanResult,
        note: coachText(input.uiLanguage, "feedback.noteFocusedTargetInvalid"),
      };
    }
    // The recorder enforces the size before upload. This shared decoder is
    // also used by incremental live chunks, so both trusted paths reject the
    // same malformed or oversized payloads.
    let rawBase64: string;
    let audioBuffer: Buffer;
    try {
      ({ rawBase64, audioBuffer } = decodeRecitationAudio(input.audioBase64));
    } catch (error) {
      // Upload/payload failure class, named in the logs: the bytes never
      // reached transcription. The client already shows its own sentence
      // for this; the log carries the stable tRPC code so a real-device
      // run can tell "upload corrupt" from "service down".
      console.error("[recitation] audio payload rejected", {
        route: "recitation.evaluate",
        requestId: ctx.requestId ?? null,
        code: error instanceof TRPCError ? error.code : "UNKNOWN",
        base64Chars: input.audioBase64.length,
        mimeType: input.mimeType,
        attemptScope: input.attemptScope,
      });
      throw error;
    }

    await enforceRecitationRateLimit(ctx);

    // Archiving the attempt is a side effect, not a prerequisite: storage
    // runs on Forge while transcription runs on OpenAI, so the review has to
    // work with OPENAI_API_KEY alone. Recordings are learners' voices, so
    // upload only when the operator opted in (RECITATION_ARCHIVE_AUDIO=1)
    // and Forge is configured, and never fail the review because the
    // archive step did.
    if (ENV.archiveRecitationAudio && isStorageConfigured()) {
      const extension = input.mimeType === "audio/wav" ? "wav" : input.mimeType === "audio/ogg" ? "ogg" : input.mimeType === "audio/mp4" ? "m4a" : "webm";
      try {
        await storagePut(
          `recitation-attempts/guest/${input.surah}-${input.ayah}-${Date.now()}.${extension}`,
          audioBuffer,
          input.mimeType,
        );
      } catch (error) {
        console.warn("[recitation] Attempt audio was not archived", error);
      }
    }

    // No `prompt` here, deliberately. Whisper's prompt parameter is decoder
    // priming rather than an instruction — the text is treated as the
    // transcript preceding this audio — so OpenAI's guidance is that it must
    // be in the same language as the audio. The English instruction that used
    // to sit here primed an English decoder for Arabic speech, nudging the
    // model toward translating rather than transcribing. Priming with Arabic
    // instead would be worse for this feature specifically: any Quranic text
    // in the prompt biases the decoder toward emitting those exact words,
    // which would inflate the recall score this endpoint exists to measure.
    // `language: "ar"` is the supported way to pin the language.
    // The specialist evaluator and generic transcription serve distinct roles.
    // Start them together to avoid adding serial latency: a configured acoustic
    // service can return confidence-gated sound observations while transcription
    // remains the reliable fallback for word recall and place-keeping.
    // Live pilot stage timing (staff validation runs on the live route only;
    // undefined — and every mark a no-op — for Study, Tutor and ordinary
    // requests). Transcription and the evaluator overlap here, so each gets
    // its own start and end rather than a serial slot.
    const liveStages = ctx.validationAttempt?.liveStages;
    if (input.attemptScope === "ayah") beginLiveStage(liveStages, "evaluator");
    const quranAwareReviewPromise = input.attemptScope === "ayah"
      ? evaluateQuranAwareAudio({
          audioBase64: rawBase64,
          mimeType: input.mimeType,
          expectedArabic: input.expectedArabic,
          surah: input.surah,
          ayah: input.ayah,
          learningLevel: input.learningLevel,
          // The external evaluator writes the summary and finding guidance
          // the learner reads; it needs the language to write them in.
          uiLanguage: input.uiLanguage,
        }, {
          // The opaque request ID lets the evaluator's log join this
          // request. Diagnostics are collected only inside an active staff
          // validation run and never enter the response.
          correlationId: ctx.requestId ?? null,
          ...(ctx.validationAttempt?.researchConsent
            ? { researchConsent: ctx.validationAttempt.researchConsent }
            : {}),
          onDiagnostics: ctx.validationAttempt
            ? (diagnostics) => {
                if (ctx.validationAttempt) recordAttemptAcoustic(ctx.validationAttempt, diagnostics);
              }
            : undefined,
        })
      : Promise.resolve(EMPTY_QURAN_AWARE_REVIEW);
    if (liveStages && input.attemptScope === "ayah") {
      // A side branch: the awaited promise below is untouched, and a
      // rejection is still delivered to that await exactly as before.
      quranAwareReviewPromise.then(
        (review) => endLiveStage(liveStages, "evaluator", evaluatorStageOutcome(review.status)),
        () => endLiveStage(liveStages, "evaluator", "failed"),
      );
    }
    beginLiveStage(liveStages, "transcription");
    const transcription = await transcribeAudio({
      audio: audioBuffer,
      mimeType: input.mimeType,
      language: "ar",
    });
    if (liveStages) {
      if ("error" in transcription) {
        endLiveStage(liveStages, "transcription", "failed", summarizeTranscriptionFailure(transcription).code);
      } else {
        endLiveStage(liveStages, "transcription", "succeeded");
      }
    }
    const quranAwareReview = await quranAwareReviewPromise;
    /**
     * A stable reason the client can render in the learner's own language.
     * The English strings below remain in the response for API compatibility
     * and for server logs, but no learner-facing surface reads them: the
     * Study view renders `reviewMessageCode` through its locale pack.
     */
    const unavailableReview = (reviewMessage: string | null, transcript: string, nextStep: CoachTextRef, reviewMessageCode: "transcription_failed" | "no_arabic_returned") => ({
      attemptScope: input.attemptScope,
      recitationScoreScope: "none" as const,
      focusedWordResult: input.attemptScope === "word"
        ? {
            recognition: "unknown" as const,
            reason: reviewMessageCode === "transcription_failed" ? "transcription_failed" as const : "no_arabic_returned" as const,
          }
        : null,
      correctionSession: input.attemptScope === "word" && focusedTarget
        ? focusedCorrectionSession(focusedTarget, "unknown")
        : null,
      reviewMessageCode,
      // No usable transcript means no evidence, so the tracker holds the
      // learner exactly where they were rather than guessing.
      verseFollowing: input.attemptScope === "word"
        ? focusedVerseFollowing({
            surah: input.surah,
            ayah: input.ayah,
            totalAyahs,
            position,
            target: focusedTarget,
            recognition: "unknown",
          })
        : followRecitation({ position, totalAyahs, alignment: null, transcriptUsable: false }),
      expectedWords: [],
      extraWords: [],
      matchedCount: 0,
      totalWords: tokenizeArabic(input.expectedArabic).length,
      score: 0,
      corrections: [],
      fallbackNextStep: nextStep,
      transcript,
      encouragement: coachText(input.uiLanguage, "feedback.unavailableEncouragement"),
      nextStep: resolveCoachTextRef(input.uiLanguage, nextStep),
      spokenGuidance: coachText(input.uiLanguage, "feedback.unavailableSpoken"),
      spokenGuidanceKey: { key: "feedback.unavailableSpoken" },
      wordReviewAvailable: false,
      reviewStatus: "unavailable" as const,
      reviewMessage,
      quranAwareReview,
      learningPlan: learningPlanResult,
      note: input.attemptScope === "word"
        ? coachText(input.uiLanguage, "feedback.noteFocusedTargetActive")
        : coachText(input.uiLanguage, "feedback.noteNoWordScore"),
    });

    if ("error" in transcription) {
      // Diagnostics for the real-device failure hunt (2026-09-14): every
      // failure class below collapses into the same learner-facing
      // "the speech service did not respond" message, so the class would
      // otherwise be invisible. Log it structured and numeric — code, HTTP
      // status when the provider answered, key-presence as a boolean — and
      // carry the same summary in `reviewMessage`, which no learner-facing
      // surface renders but which is visible in the network response. No
      // API key, no audio bytes, no transcript leaves this branch.
      const failure = summarizeTranscriptionFailure(transcription);
      console.error("[recitation] transcription failed", {
        route: "recitation.evaluate",
        requestId: ctx.requestId ?? null,
        code: failure.code,
        httpStatus: failure.httpStatus,
        keyConfigured: ENV.openaiApiKey.length > 0,
        audioBytes: audioBuffer.byteLength,
        mimeType: input.mimeType,
        attemptScope: input.attemptScope,
      });
      // An empty transcript is not a service outage: the provider answered
      // 200 and had nothing to say. The honest class is "nothing usable
      // came back", which the client already renders truthfully — the
      // learner is told to record again, not that the service is down.
      const emptyTranscript = failure.code === "EMPTY_TRANSCRIPT";
      return unavailableReview(
        `transcription:${failure.code}${failure.httpStatus ? `:${failure.httpStatus}` : ""}`,
        "",
        { key: emptyTranscript ? "feedback.noArabicNextStep" : "feedback.transcriptionFailedNextStep" },
        emptyTranscript ? "no_arabic_returned" : "transcription_failed",
      );
    }

    // The whisper no-speech summary is the capture diagnostic: a high mean
    // no_speech_prob on a short clip means the microphone captured no
    // voice — a capture failure, not a transcription failure. Numeric only.
    const whisperSummary = summarizeWhisperResponse(transcription);
    if (!hasArabicScript(transcription.text)) {
      console.warn("[recitation] transcription returned no Arabic", {
        route: "recitation.evaluate",
        requestId: ctx.requestId ?? null,
        noSpeechProbMean: whisperSummary.noSpeechProbMean,
        durationSec: whisperSummary.durationSec,
        transcriptChars: transcription.text.length,
        audioBytes: audioBuffer.byteLength,
        mimeType: input.mimeType,
      });
      return unavailableReview(
        whisperSummary.noSpeechProbMean === null
          ? "no-arabic:no-segments"
          : `no-arabic:no-speech-prob=${whisperSummary.noSpeechProbMean.toFixed(2)}:duration=${whisperSummary.durationSec.toFixed(1)}s`,
        transcription.text,
        { key: "feedback.noArabicNextStep" },
        "no_arabic_returned",
      );
    }

    if (input.attemptScope === "word" && focusedTarget) {
      beginLiveStage(liveStages, "alignment");
      const focusedWordResult = evaluateFocusedWordTranscript(focusedTarget, transcription.text);
      endLiveStage(liveStages, "alignment", "succeeded");
      const recognition = focusedWordResult.recognition;
      const heard = tokenizeArabic(transcription.text)[0] ?? null;
      const reviewedWord = {
        expected: focusedTarget.canonicalArabic,
        heard,
        status: recognition === "recognised" ? "matched" as const : "review" as const,
        wordIndex: focusedTarget.targetWordIndex,
      };
      const reviewable = recognition !== "unknown";
      const nextStep: CoachTextRef = recognition === "recognised"
        ? { key: "feedback.focusedRecognisedNext" }
        : recognition === "not-recognised"
          ? { key: "feedback.focusedNotRecognisedNext" }
          : { key: "feedback.focusedUnclearNext" };

      return {
        attemptScope: input.attemptScope,
        recitationScoreScope: reviewable ? "word" as const : "none" as const,
        focusedWordResult,
        correctionSession: focusedCorrectionSession(focusedTarget, recognition),
        reviewMessageCode: recognition === "unknown" ? "focused_unclear" as const : null,
        verseFollowing: focusedVerseFollowing({
          surah: input.surah,
          ayah: input.ayah,
          totalAyahs,
          position,
          target: focusedTarget,
          recognition,
        }),
        expectedWords: reviewable ? [reviewedWord] : [],
        extraWords: [],
        matchedCount: recognition === "recognised" ? 1 : 0,
        totalWords: reviewable ? 1 : 0,
        score: recognition === "recognised" ? 100 : 0,
        corrections: recognition === "not-recognised" ? [reviewedWord] : [],
        fallbackNextStep: nextStep,
        transcript: transcription.text,
        encouragement: recognition === "recognised"
          ? coachText(input.uiLanguage, "feedback.focusedRecognisedEncouragement")
          : coachText(input.uiLanguage, "feedback.focusedKeepFocusedEncouragement"),
        nextStep: resolveCoachTextRef(input.uiLanguage, nextStep),
        spokenGuidance: resolveCoachTextRef(input.uiLanguage, nextStep),
        spokenGuidanceKey: nextStep,
        wordReviewAvailable: reviewable,
        reviewStatus: "available" as const,
        reviewMessage: null,
        quranAwareReview: EMPTY_QURAN_AWARE_REVIEW,
        learningPlan: learningPlanResult,
        note: coachText(input.uiLanguage, "feedback.noteFocusedChecks"),
      };
    }

    beginLiveStage(liveStages, "alignment");
    const assessment = assessRecitationTranscript(input.expectedArabic, transcription.text);
    // Position tracking reuses this alignment as its only evidence — there is
    // one word aligner in the app, and this is it. The neighbours are aligned
    // with the same function so a repeated or prematurely started ayah is
    // recognised from the same kind of evidence.
    const verseFollowing = followRecitation({
      position,
      totalAyahs,
      alignment: assessment,
      previousAyahAlignment: input.previousAyahArabic
        ? assessRecitationTranscript(input.previousAyahArabic, transcription.text)
        : null,
      nextAyahAlignment: input.nextAyahArabic
        ? assessRecitationTranscript(input.nextAyahArabic, transcription.text)
        : null,
    });
    endLiveStage(liveStages, "alignment", "succeeded");
    const coach = createCoachSummary({ ...assessment, learningLevel: input.learningLevel, uiLanguage: input.uiLanguage });

    return {
      ...assessment,
      attemptScope: input.attemptScope,
      recitationScoreScope: "ayah" as const,
      focusedWordResult: null,
      correctionSession: ayahCorrectionSession(verseFollowing),
      reviewMessageCode: null,
      verseFollowing,
      quranAwareReview,
      learningPlan: learningPlanResult,
      transcript: transcription.text,
      encouragement: coach.encouragement,
      nextStep: coach.nextStep,
      spokenGuidance: coach.spokenGuidance,
      spokenGuidanceKey: coach.spokenGuidanceKey,
      wordReviewAvailable: true,
      reviewStatus: "available" as const,
      reviewMessage: null,
      note: quranAwareReview.status === "available"
        ? coachText(input.uiLanguage, "feedback.noteAyahAcoustic")
        : coachText(input.uiLanguage, "feedback.noteAyahTranscription"),
    };
  };

  type RecitationReview = Awaited<ReturnType<typeof evaluateRecitationAttempt>>;

  type LiveRouteReplay = {
    recognitionStatus: "transcribed" | "unavailable";
    event: LiveWordOmittedEvent | null;
    nextChannel: LiveListeningDirective;
    timing: LiveAudioTiming;
    recitation: RecitationReview | null;
    tutor: TutorHandoffResult | null;
    outcome: TutorRecitationOutcome | null;
  };

  /**
   * The review as it may be stored for answering a repeated request: the
   * verdicts, and nothing the learner said. A repeat therefore moves the lesson
   * identically but shows no heard words. Built from named fields, so a field
   * added to the review later is not stored until someone decides it may be.
   */
  const withoutLearnerSpeech = (review: RecitationReview): RecitationReview => {
    const unheard = <T extends { heard: string | null }>(words: T[]): T[] =>
      words.map((word) => ({ ...word, heard: null }));
    return {
      attemptScope: review.attemptScope,
      recitationScoreScope: review.recitationScoreScope,
      focusedWordResult: review.focusedWordResult && {
        recognition: review.focusedWordResult.recognition,
        reason: review.focusedWordResult.reason,
      },
      correctionSession: review.correctionSession,
      verseFollowing: review.verseFollowing,
      expectedWords: unheard(review.expectedWords),
      extraWords: unheard(review.extraWords),
      matchedCount: review.matchedCount,
      totalWords: review.totalWords,
      score: review.score,
      corrections: unheard(review.corrections),
      fallbackNextStep: review.fallbackNextStep,
      transcript: "",
      // Fixed sentences chosen by the verdict; no heard word can be in them.
      encouragement: review.encouragement,
      nextStep: review.nextStep,
      spokenGuidance: review.spokenGuidance,
      spokenGuidanceKey: review.spokenGuidanceKey,
      wordReviewAvailable: review.wordReviewAvailable,
      reviewStatus: review.reviewStatus,
      reviewMessage: null,
      reviewMessageCode: review.reviewMessageCode,
      quranAwareReview: EMPTY_QURAN_AWARE_REVIEW,
      learningPlan: review.learningPlan,
      note: review.note,
    } as RecitationReview;
  };

  const liveAcknowledgement = (
    status: LiveInputAcknowledgement["status"],
    input: z.output<typeof liveTutorAudioInput>,
    appliedSequence: number,
  ): LiveInputAcknowledgement => ({
    status,
    turnId: input.turnId,
    chunkId: input.chunkId,
    sequence: input.sequence,
    appliedSequence,
  });

  const idleDirective = (phase: "listening" | "interrupted" | "paused" | "completed" | "stopped" | undefined): LiveListeningDirective => {
    if (!phase) return "do-not-listen";
    if (phase === "paused" || phase === "completed" || phase === "stopped") return "do-not-listen";
    if (phase === "interrupted") return "wait";
    return "keep-listening";
  };

  return router({
    // Stateless, typed chunk orchestration. Clients carry the returned session
    // into the next request; only finalized chunks can change its durable place.
    ingestChunk: publicProcedure.input(recitationChunkInput).mutation(({ input }) => ingestRecitationChunk(input)),
    evaluate: observedFinalRecitationProcedure.input(recitationInput).mutation(async ({ ctx, input }) =>
      withValidationCorrelation(ctx, await evaluateRecitationAttempt({ ctx, input }))),
    evaluateWithTutor: observedFinalRecitationProcedure.input(tutorRecitationInput).mutation(async ({ ctx, input }) => {
      const respond = <T extends Record<string, unknown>>(payload: T) => withValidationCorrelation(ctx, payload);
      const lookup = await getTrustedTutorSession(input.session);
      if (lookup.status !== "current") {
        return respond({ recitation: null, tutor: lookup.handoff, outcome: tutorOutcome(lookup.handoff) });
      }

      let trustedInput: RecitationEvaluationInput | null;
      try {
        trustedInput = await trustedTutorRecitationInput(lookup.session, input.attempt);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: "The tutor could not establish trusted Quran context for this recording.",
          cause: error,
        });
      }
      if (!trustedInput) {
        const rejected = await rejectTrustedTutorRecitation(input.session);
        return respond({ recitation: null, tutor: rejected, outcome: tutorOutcome(rejected) });
      }

      const recitation = await evaluateRecitationAttempt({ ctx, input: trustedInput });
      const tutor = await applyTrustedTutorRecitation(input.session, {
        surah: lookup.session.surah,
        ayah: lookup.session.ayah,
        result: recitation,
      });

      // The session may change while transcription is in flight. Never hand a
      // now-stale completion result to the browser as an accepted tutor turn.
      // The outcome travels with the pair so every surface reads one verdict.
      return respond(tutor.status === "updated"
        ? {
            // The lesson went on to the whole ayah without having made the word
            // out, so the review must not still ask for the word alone.
            recitation: trustedInput.attemptScope === "word" && tutor.action.kind === "ask-full-ayah" && tutor.action.reason !== "target-recognised"
              ? withNextStep(recitation, trustedInput.uiLanguage, { key: "tutor.reciteFullAyah" })
              : recitation,
            tutor,
            outcome: tutorOutcome(tutor, recitation.verseFollowing.reason),
          }
        : { recitation: null, tutor, outcome: tutorOutcome(tutor) });
    }),
    // Validation observation (real-device validation plan, Wave 0): records
    // server-held position checkpoints, exact correction decisions, and
    // playback-directive evidence into the active validation run's ledger.
    // Observation-only and guarded — with no active run this is a plain
    // pass-through and router behavior is unchanged.
    startLive: observedLiveProcedure.input(liveTutorStartInput).mutation(async ({ ctx, input }) => {
      // How often this learner's browser may send rolling audio. Decided here,
      // next to the limits it has to stay under, never by the browser.
      const chunkIntervalMs = liveChunkIntervalMs(ctx);
      const lookup = await getTrustedTutorSession(input.session);
      if (lookup.status !== "current") {
        return { stream: null, tutor: lookup.handoff, nextChannel: "do-not-listen" as const, chunkIntervalMs };
      }
      const session = lookup.session;
      if (session.phase === "paused" || session.phase === "completed" || session.phase === "stopped") {
        return {
          stream: null,
          tutor: await rejectTrustedTutorRecitation(input.session),
          nextChannel: "do-not-listen" as const,
          chunkIntervalMs,
        };
      }
      const stream = await startContinuousTutorStream(session);
      const nextChannel: LiveListeningDirective = session.activeCorrection
        ? session.activeCorrection.stage === "recite-ayah" ? "listen-for-full-ayah" : "listen-for-target-word"
        : "keep-listening";
      return { stream, tutor: null, nextChannel, chunkIntervalMs };
    }),
    ingestLiveAudio: observedLiveProcedure.input(liveTutorAudioInput).mutation(async ({ ctx, input }) => {
      // Staff validation runs only; undefined for every ordinary request, so
      // each stage mark below is a no-op and the response is unchanged.
      const liveStages = (ctx as ValidationAwareContext).validationAttempt?.liveStages;
      const { audioBuffer } = decodeRecitationAudio(input.audioBase64);
      const audioHash = createHash("sha256").update(audioBuffer).digest("hex");
      const reservation = await reserveContinuousTutorInput<LiveRouteReplay>({
        streamId: input.streamId,
        tutorSessionId: input.session.sessionId,
        turnId: input.turnId,
        chunkId: input.chunkId,
        sequence: input.sequence,
        turnComplete: input.turnComplete,
        audioHash,
      });
      const timingBase = {
        captureStartedAtMs: input.captureStartedAtMs,
        captureEndedAtMs: input.captureEndedAtMs,
      };

      if (reservation.status !== "reserved") {
        const replay = reservation.status === "duplicate" ? reservation.replay : null;
        return {
          acknowledgement: reservation.acknowledgement,
          stream: reservation.snapshot,
          recognitionStatus: replay?.recognitionStatus ?? "not-run" as const,
          event: replay?.event ?? null,
          nextChannel: replay?.nextChannel ?? idleDirective(reservation.snapshot?.phase),
          timing: replay?.timing ?? liveTiming(timingBase),
          recitation: replay?.recitation ?? null,
          tutor: replay?.tutor ?? null,
          outcome: replay?.outcome ?? null,
        };
      }

      const { claim } = reservation;
      // The lesson moved while this audio was being worked on. Whatever was
      // decided from it is dropped, unsaved, and the browser is told where the
      // lesson is now.
      const supersededLiveInput = async (recognitionStatus: "transcribed" | "unavailable", timing: LiveAudioTiming) => {
        const tutor = await supersededTutorHandoff(input.session);
        await abortContinuousTutorInput(claim);
        return {
          acknowledgement: liveAcknowledgement("stale", input, reservation.snapshot.lastSequence),
          stream: reservation.snapshot,
          recognitionStatus,
          event: null,
          nextChannel: "do-not-listen" as const,
          timing,
          recitation: null,
          tutor,
          outcome: tutorOutcome(tutor),
        };
      };
      try {
        const lookup = await getTrustedTutorSession(input.session);
        if (lookup.status !== "current") {
          await abortContinuousTutorInput(claim);
          return {
            acknowledgement: liveAcknowledgement("stale", input, reservation.snapshot.lastSequence),
            stream: reservation.snapshot,
            recognitionStatus: "not-run" as const,
            event: null,
            nextChannel: "do-not-listen" as const,
            timing: liveTiming(timingBase),
            recitation: null,
            tutor: lookup.handoff,
            outcome: tutorOutcome(lookup.handoff),
          };
        }

        const session = lookup.session;
        const inactive = session.phase === "paused" || session.phase === "completed" || session.phase === "stopped";
        const blockedIncrement = !input.turnComplete && (input.attemptScope === "word" || Boolean(session.activeCorrection));
        if (inactive || blockedIncrement) {
          await abortContinuousTutorInput(claim);
          return {
            acknowledgement: liveAcknowledgement("rejected", input, reservation.snapshot.lastSequence),
            stream: reservation.snapshot,
            recognitionStatus: "not-run" as const,
            event: null,
            nextChannel: inactive ? "do-not-listen" as const : "wait" as const,
            timing: liveTiming(timingBase),
            recitation: null,
            tutor: null,
            outcome: null,
          };
        }

        if (input.turnComplete) {
          const trustedInput = await trustedTutorRecitationInput(session, {
            audioBase64: input.audioBase64,
            mimeType: input.mimeType,
            learningLevel: input.learningLevel,
            uiLanguage: input.uiLanguage,
            attemptScope: input.attemptScope,
          });
          if (!trustedInput) {
            await abortContinuousTutorInput(claim);
            const rejectedInput = await rejectTrustedTutorRecitation(input.session);
            return {
              acknowledgement: liveAcknowledgement("rejected", input, reservation.snapshot.lastSequence),
              stream: reservation.snapshot,
              recognitionStatus: "not-run" as const,
              event: null,
              nextChannel: "wait" as const,
              timing: liveTiming(timingBase),
              recitation: null,
              tutor: rejectedInput,
              outcome: tutorOutcome(rejectedInput),
            };
          }

          const recitation = await evaluateRecitationAttempt({ ctx, input: trustedInput });
          beginLiveStage(liveStages, "decision");
          const tutor = decideTutorRecitation(session, {
            surah: session.surah,
            ayah: session.ayah,
            result: recitation,
          });
          endLiveStage(liveStages, "decision", tutor.status === "updated" && tutor.session ? "succeeded" : tutor.status === "stale" ? "stale" : "rejected");
          if (tutor.status !== "updated" || !tutor.session) {
            await abortContinuousTutorInput(claim);
            return {
              acknowledgement: liveAcknowledgement(tutor.status === "stale" ? "stale" : "rejected", input, reservation.snapshot.lastSequence),
              stream: reservation.snapshot,
              recognitionStatus: "transcribed" as const,
              event: null,
              nextChannel: "do-not-listen" as const,
              timing: liveTiming({ ...timingBase, recognitionResultAtMs: Date.now() }),
              recitation: null,
              tutor,
              outcome: tutorOutcome(tutor),
            };
          }

          const tracker = createLiveQuranTracker(tutor.session.surah, tutor.session.ayah);
          tracker.expectedWordIndex = tutor.session.expectedWordIndex;
          const actionAt = Date.now();
          const replay: LiveRouteReplay = {
            recognitionStatus: recitation.reviewStatus === "unavailable" ? "unavailable" : "transcribed",
            event: null,
            nextChannel: tutor.action.nextChannel,
            timing: liveTiming({ ...timingBase, recognitionResultAtMs: actionAt, tutorActionAtMs: actionAt }),
            recitation,
            tutor,
            outcome: tutorOutcome(tutor, recitation.verseFollowing.reason),
          };
          beginLiveStage(liveStages, "commit");
          const committed = await commitContinuousTutorInput({
            claim,
            turnId: input.turnId,
            chunkId: input.chunkId,
            sequence: input.sequence,
            previousSession: session,
            tutorSession: tutor.session,
            directive: tutor.action.nextChannel,
            tracker,
            replay: { ...replay, recitation: withoutLearnerSpeech(recitation) },
          });
          endLiveStage(liveStages, "commit", committed.status === "committed" ? "succeeded" : committed.status === "session-moved" ? "stale" : "failed");
          if (committed.status === "session-moved") return await supersededLiveInput("transcribed", replay.timing);
          if (committed.status !== "committed") throw new TRPCError({ code: "CONFLICT", message: "The live turn could not be committed." });
          return {
            acknowledgement: committed.acknowledgement,
            stream: committed.snapshot,
            ...replay,
          };
        }

        await enforceRecitationRateLimit(ctx, checkLiveRecitationRateLimit);
        const context = await getQuranAyahContext(session.surah, session.ayah);
        if (context.totalAyahs !== session.totalAyahs) {
          await abortContinuousTutorInput(claim);
          return {
            acknowledgement: liveAcknowledgement("rejected", input, reservation.snapshot.lastSequence),
            stream: reservation.snapshot,
            recognitionStatus: "not-run" as const,
            event: null,
            nextChannel: "do-not-listen" as const,
            timing: liveTiming(timingBase),
            recitation: null,
            tutor: await rejectTrustedTutorRecitation(input.session),
          };
        }

        beginLiveStage(liveStages, "transcription");
        const transcription = await transcribeAudio({ audio: audioBuffer, mimeType: input.mimeType, language: "ar" });
        if (liveStages) {
          if ("error" in transcription) {
            endLiveStage(liveStages, "transcription", "failed", summarizeTranscriptionFailure(transcription).code);
          } else {
            endLiveStage(liveStages, "transcription", "succeeded");
          }
        }
        if ("error" in transcription) {
          // Same diagnostics as the finalised-turn path: an interim chunk
          // that cannot be transcribed reports `recognitionStatus:
          // "unavailable"` to the browser with no cause attached, so name
          // the failure class here. Numeric and secret-free.
          const failure = summarizeTranscriptionFailure(transcription);
          console.error("[recitation] transcription failed", {
            route: "recitation.ingestLiveAudio",
            requestId: ctx.requestId ?? null,
            code: failure.code,
            httpStatus: failure.httpStatus,
            keyConfigured: ENV.openaiApiKey.length > 0,
            audioBytes: audioBuffer.byteLength,
            mimeType: input.mimeType,
            sequence: input.sequence,
          });
        }
        const recognitionResultAtMs = Date.now();
        const currentLookup = await getTrustedTutorSession(input.session);
        if (currentLookup.status !== "current") {
          await abortContinuousTutorInput(claim);
          return {
            acknowledgement: liveAcknowledgement("stale", input, reservation.snapshot.lastSequence),
            stream: reservation.snapshot,
            recognitionStatus: "error" in transcription ? "unavailable" as const : "transcribed" as const,
            event: null,
            nextChannel: "do-not-listen" as const,
            timing: liveTiming({ ...timingBase, recognitionResultAtMs }),
            recitation: null,
            tutor: currentLookup.handoff,
          };
        }
        beginLiveStage(liveStages, "tracker");
        const trackerUpdate = updateLiveQuranTracker({
          tracker: reservation.snapshot.tracker,
          expectedArabic: context.expectedArabic,
          transcript: "error" in transcription ? "" : transcription.text,
          stability: input.stability,
          sequence: input.sequence,
        });
        endLiveStage(liveStages, "tracker", "succeeded");
        const omission = trackerUpdate.omission;
        if (omission) beginLiveStage(liveStages, "decision");
        const tutor = omission ? decideTutorLiveOmission(session, omission) : null;
        if (tutor) endLiveStage(liveStages, "decision", tutor.status === "updated" && tutor.session ? "succeeded" : tutor.status === "stale" ? "stale" : "rejected");
        if (tutor && (tutor.status !== "updated" || !tutor.session)) {
          await abortContinuousTutorInput(claim);
          return {
            acknowledgement: liveAcknowledgement(tutor.status === "stale" ? "stale" : "rejected", input, reservation.snapshot.lastSequence),
            stream: reservation.snapshot,
            recognitionStatus: "error" in transcription ? "unavailable" as const : "transcribed" as const,
            event: null,
            nextChannel: "do-not-listen" as const,
            timing: liveTiming({ ...timingBase, recognitionResultAtMs }),
            recitation: null,
            tutor,
            outcome: tutor ? tutorOutcome(tutor) : null,
          };
        }

        const trustedSession = tutor?.session ?? session;
        const nextChannel: LiveListeningDirective = omission ? "interrupt-learner" : "keep-listening";
        const tutorActionAtMs = omission ? Date.now() : null;
        const replay: LiveRouteReplay = {
          recognitionStatus: "error" in transcription ? "unavailable" : "transcribed",
          event: omission,
          nextChannel,
          timing: liveTiming({ ...timingBase, recognitionResultAtMs, omission, tutorActionAtMs }),
          recitation: null,
          tutor,
          outcome: tutor ? tutorOutcome(tutor) : null,
        };
        beginLiveStage(liveStages, "commit");
        const committed = await commitContinuousTutorInput({
          claim,
          turnId: input.turnId,
          chunkId: input.chunkId,
          sequence: input.sequence,
          previousSession: session,
          tutorSession: trustedSession,
          directive: nextChannel,
          tracker: trackerUpdate.tracker,
          replay,
        });
        endLiveStage(liveStages, "commit", committed.status === "committed" ? "succeeded" : committed.status === "session-moved" ? "stale" : "failed");
        if (committed.status === "session-moved") return await supersededLiveInput(replay.recognitionStatus, replay.timing);
        if (committed.status !== "committed") throw new TRPCError({ code: "CONFLICT", message: "The live chunk could not be committed." });
        return {
          acknowledgement: committed.acknowledgement,
          stream: committed.snapshot,
          ...replay,
        };
      } catch (error) {
        await abortContinuousTutorInput(claim);
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: "The live Tutor could not process this audio turn.",
          cause: error,
        });
      }
    }),
  });
})();
