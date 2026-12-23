import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { resetRecitationRateLimitForTests } from "./recitationRateLimit";
import { resetLiveTutorSessionsForTests } from "./tutorRouter";
import { MAX_AUDIO_BYTES } from "@shared/recording";
import { resolvePack } from "../locales/index";
import en from "../locales/en";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  resetRecitationRateLimitForTests();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const AYAH = "بسم الله الرحمن الرحيم";
const FATIHA_2 = "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ";
const FATIHA = [
  "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ",
  FATIHA_2,
  "ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ",
  "مَـٰلِكِ يَوْمِ ٱلدِّينِ",
  "إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ",
  "ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ",
  "صِرَٰطَ ٱلَّذِينَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ ٱلْمَغْضُوبِ عَلَيْهِمْ وَلَا ٱلضَّآلِّينَ",
];
const RABBI_TARGET = { surah: 1, ayah: 2, targetWordIndex: 3, expectedArabic: "رَبِّ", attemptsOnTarget: 0 };

const evaluateInput = {
  expectedArabic: AYAH,
  audioBase64: Buffer.alloc(64, 7).toString("base64"),
  mimeType: "audio/webm" as const,
  surah: 1,
  ayah: 1,
};

beforeEach(() => {
  resetLiveTutorSessionsForTests();
  vi.stubEnv("QURAN_EVALUATOR_URL", "");
  vi.stubEnv("QURAN_EVALUATOR_API_KEY", "");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_URL", "");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", "");
});

// Routes each outbound call by URL so a test can assert exactly which services
// the recitation flow touched.
function stubServices(options: { failStorage?: boolean; quranEvaluator?: boolean; failTranscription?: boolean; transcriptionStatus?: number; transcript?: string | string[]; whisperSegments?: Array<{ no_speech_prob: number }> } = {}) {
  const calls: string[] = [];
  const transcripts = Array.isArray(options.transcript) ? [...options.transcript] : null;
  const defaultTranscript = typeof options.transcript === "string" ? options.transcript : AYAH;

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);

    if (options.failStorage && url.includes("/storage/")) {
      return new Response("bucket unavailable", { status: 503 });
    }

    if (url.includes("api.quran.com/api/v4/verses/by_chapter/1?")) {
      return new Response(JSON.stringify({
        verses: FATIHA.map((arabic, index) => ({
          verse_number: index + 1,
          verse_key: `1:${index + 1}`,
          text_uthmani: arabic,
          translations: [],
        })),
        pagination: { next_page: null },
      }), { status: 200 });
    }

    if (url.includes("quran-evaluator") && options.quranEvaluator) {
      return new Response(JSON.stringify({
        status: "available",
        provider: "test-quran-evaluator",
        confidence: 0.9,
        summary: "Repeat the marked word slowly with the reference reciter.",
        findings: [{ kind: "phoneme", wordIndex: 1, expectedArabic: "بسم", guidance: "Listen once, then repeat the opening sound." }],
      }), { status: 200 });
    }

    if (url.includes("/audio/transcriptions")) {
      const failStatus = options.transcriptionStatus ?? (options.failTranscription ? 503 : null);
      if (failStatus) return new Response(JSON.stringify({ error: { message: "transcription temporarily unavailable" } }), { status: failStatus });
      return new Response(JSON.stringify({
        task: "transcribe",
        language: "ar",
        duration: 2,
        text: transcripts?.shift() ?? defaultTranscript,
        segments: (options.whisperSegments ?? []).map((segment, id) => ({
          id, seek: 0, start: id, end: id + 1, text: "…", tokens: [], temperature: 0,
          avg_logprob: -1, compression_ratio: 1, no_speech_prob: segment.no_speech_prob,
        })),
      }), { status: 200 });
    }

    if (url.includes("/chat/completions")) {
      return new Response(JSON.stringify({
        id: "chatcmpl-1",
        created: 0,
        model: "gpt-5-mini",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: JSON.stringify({
              encouragement: "Well recalled.",
              nextStep: "Repeat once more at the same pace.",
              spokenGuidance: "Well recalled. Repeat once more at the same pace.",
            }),
          },
          finish_reason: "stop",
        }],
      }), { status: 200 });
    }

    if (url.includes("/storage/presign/put")) {
      return new Response(JSON.stringify({ url: "https://s3.example.test/upload" }), { status: 200 });
    }

    if (url.startsWith("https://s3.example.test/")) {
      return new Response(null, { status: 200 });
    }

    throw new Error(`Unexpected request to ${url}`);
  });

  global.fetch = fetchMock as unknown as typeof fetch;
  return calls;
}

const callerContext = {} as TrpcContext;

function contextForClient(ip: string, userId?: number): TrpcContext {
  return {
    req: {
      headers: {},
      socket: { remoteAddress: ip },
    },
    res: {},
    user: userId
      ? {
          id: userId,
          openId: `test-user-${userId}`,
          name: null,
          email: null,
          loginMethod: null,
          role: "user",
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        }
      : null,
  } as TrpcContext;
}

describe("recitation.evaluate", () => {
  // The point of the refactor: transcription takes the buffer the procedure
  // already holds, so the review runs with no Forge storage configured.
  it("reviews a recitation with only OPENAI_API_KEY configured", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    const calls = stubServices();
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.transcript).toBe(AYAH);
    expect(result.wordReviewAvailable).toBe(true);
    expect(result.score).toBe(100);
    // Coach feedback is deterministic and locale-backed now: no model prose.
    expect(result.encouragement).toBe(
      resolvePack(en).t("feedback.coachPerfectEncouragement"),
    );
    // The voice gets key references, not text: params carry no string slot
    // for Quran to enter through.
    expect(result.spokenGuidanceKey).toEqual({
      key: "feedback.coachPerfectSpoken",
      params: { nextStep: { key: "plan.qaida.afterRecordingCue" } },
    });

    // No storage traffic at all, the audio was never re-downloaded, and no
    // model is consulted for coach prose.
    expect(calls.some(url => url.includes("/storage/"))).toBe(false);
    expect(calls).toEqual([
      "https://api.openai.com/v1/audio/transcriptions",
    ]);
  });

  it("returns a retryable unavailable review when transcription cannot be completed", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");

    const calls = stubServices({ failTranscription: true });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.reviewStatus).toBe("unavailable");
    expect(result.wordReviewAvailable).toBe(false);
    // The learner-facing message travels as a stable code now, rendered from
    // the locale pack — raw transcription errors are never shown to learners.
    // The failure class travels separately in `reviewMessage`, which no
    // learner-facing surface renders: a 503 from the provider names itself.
    expect(result.reviewMessageCode).toBe("transcription_failed");
    expect(result.reviewMessage).toBe("transcription:TRANSCRIPTION_FAILED:503");
    expect(result.nextStep).toContain("retry now");
    expect(result.transcript).toBe("");
    expect(calls).toEqual(["https://api.openai.com/v1/audio/transcriptions"]);
  });
});

describe("recitation.evaluate transcription failure classes", () => {
  // The 2026-09-14 real-device failure: a normal recitation of Al-Fatihah
  // Ayah 1 ended in "the speech service did not respond". Every class below
  // collapses into that one learner message, so the class has to travel
  // separately — in the diagnostic `reviewMessage` and the server log — or
  // the next real-device run cannot tell config from provider from audio.
  const failureClassCases: Array<{ name: string; transcriptionStatus?: number; apiKey: string; expected: string }> = [
    { name: "provider authentication failure", transcriptionStatus: 401, apiKey: "test-key", expected: "transcription:TRANSCRIPTION_FAILED:401" },
    { name: "provider rate limit", transcriptionStatus: 429, apiKey: "test-key", expected: "transcription:TRANSCRIPTION_FAILED:429" },
    { name: "provider outage", transcriptionStatus: 503, apiKey: "test-key", expected: "transcription:TRANSCRIPTION_FAILED:503" },
    { name: "missing API key in the serving process", apiKey: "", expected: "transcription:SERVICE_ERROR" },
  ];

  for (const { name, transcriptionStatus, apiKey, expected } of failureClassCases) {
    it(`names the failure class for ${name} while keeping the learner message stable`, async () => {
      vi.stubEnv("OPENAI_API_KEY", apiKey);
      vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
      vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

      stubServices({ transcriptionStatus });
      const { appRouter } = await import("./routers");

      const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

      // The learner still sees one stable, safe sentence.
      expect(result.reviewMessageCode).toBe("transcription_failed");
      expect(result.reviewStatus).toBe("unavailable");
      expect(result.wordReviewAvailable).toBe(false);
      expect(result.transcript).toBe("");
      // The class travels in the diagnostic slot no learner surface renders.
      expect(result.reviewMessage).toBe(expected);
    });
  }

  it("names a network/timeout failure as a service error without a status", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const { appRouter } = await import("./routers");

    global.fetch = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.reviewMessageCode).toBe("transcription_failed");
    expect(result.reviewMessage).toBe("transcription:SERVICE_ERROR");
  });

  it("reports an empty transcript as no usable transcript, never as a service outage", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices({ transcript: "" });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    // The provider answered 200: the honest class is "nothing usable came
    // back", so the learner is told to record again — not that the service
    // is down.
    expect(result.reviewStatus).toBe("unavailable");
    expect(result.wordReviewAvailable).toBe(false);
    expect(result.reviewMessageCode).toBe("no_arabic_returned");
    expect(result.reviewMessage).toBe("transcription:EMPTY_TRANSCRIPT");
  });

  it("carries the numeric no-speech summary when no Arabic comes back", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    // Non-Arabic text with high no_speech_prob: the microphone captured no
    // voice. The diagnostic names the capture class numerically.
    stubServices({
      transcript: "hello",
      whisperSegments: [{ no_speech_prob: 0.9 }, { no_speech_prob: 0.7 }],
    });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.reviewMessageCode).toBe("no_arabic_returned");
    expect(result.reviewMessage).toBe("no-arabic:no-speech-prob=0.80:duration=2.0s");
  });

  it("names the no-segments case when the provider returns no segment detail", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices({ transcript: "hello" });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.reviewMessageCode).toBe("no_arabic_returned");
    expect(result.reviewMessage).toBe("no-arabic:no-segments");
  });

  it("never leaks the API key, audio, or transcript in the failure diagnostics", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    stubServices({ transcriptionStatus: 401 });
    const { appRouter } = await import("./routers");

    const errors: Array<unknown[]> = [];
    const originalError = console.error;
    console.error = ((...args: unknown[]) => { errors.push(args); }) as typeof console.error;
    try {
      const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);
      expect(result.reviewMessage).toBe("transcription:TRANSCRIPTION_FAILED:401");
    } finally {
      console.error = originalError;
    }

    const serialised = JSON.stringify(errors);
    expect(serialised).not.toContain("test-key");
    expect(serialised).not.toContain(evaluateInput.audioBase64);
    expect(serialised).not.toContain(AYAH);
  });

  it("serves deterministic locale-keyed coach feedback in every language, never English, never model prose", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");

    const calls = stubServices();
    const { appRouter } = await import("./routers");

    // The stubbed transcript matches the expected ayah exactly, so the
    // score-100 path applies — the path that used to hardcode English.
    for (const code of ["en", "ps", "fa-AF", "ur", "ar"] as const) {
      resetRecitationRateLimitForTests();
      const result = await appRouter.createCaller(callerContext).recitation.evaluate({
        ...evaluateInput,
        uiLanguage: code,
      });

      const pack = await import(`../locales/${code}/index.ts`).then((m) => m.default);
      const t = resolvePack(pack).t;
      const enT = resolvePack(en).t;
      const afterRecordingCue = t("plan.qaida.afterRecordingCue");
      expect(result.score).toBe(100);
      expect(result.encouragement).toBe(t("feedback.coachPerfectEncouragement"));
      expect(result.nextStep).toBe(afterRecordingCue);
      expect(result.spokenGuidance).toBe(
        t("feedback.coachPerfectSpoken", { nextStep: afterRecordingCue }),
      );
      // The coaching voice gets the key, not text: display and speech resolve
      // the same sentence, and no text ever reaches a synthesiser.
      expect(result.spokenGuidanceKey).toEqual({
        key: "feedback.coachPerfectSpoken",
        params: { nextStep: { key: "plan.qaida.afterRecordingCue" } },
      });
      expect(result.note).toBe(t("feedback.noteAyahTranscription"));

      if (code !== "en") {
        // No English leakage: no deterministic sentence may equal the
        // English pack's rendering.
        expect(result.encouragement).not.toBe(enT("feedback.coachPerfectEncouragement"));
        expect(result.nextStep).not.toBe(enT("plan.qaida.afterRecordingCue"));
        expect(result.spokenGuidance).not.toBe(
          enT("feedback.coachPerfectSpoken", { nextStep: enT("plan.qaida.afterRecordingCue") }),
        );
        expect(result.note).not.toBe(enT("feedback.noteAyahTranscription"));
      }
    }

    // The coach summary is deterministic now: no model call for prose.
    expect(calls.some((url) => url.includes("/chat/completions"))).toBe(false);
  });

  it("includes a confidence-gated specialised review when an evaluator is configured", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("QURAN_EVALUATOR_URL", "https://quran-evaluator.example.test");

    const calls = stubServices({ quranEvaluator: true });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.wordReviewAvailable).toBe(true);
    expect(result.quranAwareReview).toEqual({
      status: "available",
      provider: "test-quran-evaluator",
      confidence: 0.9,
      summary: "Repeat the marked word slowly with the reference reciter.",
      findings: [{ kind: "phoneme", wordIndex: 1, expectedArabic: "بسم", guidance: "Listen once, then repeat the opening sound." }],
      canDriveLearnerCorrection: false,
    });
    expect(calls).toContain("https://quran-evaluator.example.test/v1/evaluate");
  });

  it("does not archive learner audio unless the operator opted in, even with Forge storage configured", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "https://forge.example.test");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "forge-key");
    vi.stubEnv("RECITATION_ARCHIVE_AUDIO", "");

    const calls = stubServices();
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.wordReviewAvailable).toBe(true);
    expect(calls.some(url => url.includes("/storage/"))).toBe(false);
  });

  it("archives the attempt when Forge storage is configured and archiving is opted in", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "https://forge.example.test");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "forge-key");
    vi.stubEnv("RECITATION_ARCHIVE_AUDIO", "1");

    const calls = stubServices();
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.wordReviewAvailable).toBe(true);
    expect(calls.some(url => url.includes("/v1/storage/presign/put"))).toBe(true);
    expect(calls).toContain("https://s3.example.test/upload");
  });

  // Learn offers two levels now; a review carries the plan for the level the
  // learner is actually on, and the retired names are no longer accepted.
  it("returns the plan for the learner's level, defaulting to Qaida", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices();
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(callerContext);

    const defaulted = await caller.recitation.evaluate(evaluateInput);
    expect(defaulted.learningPlan.level).toBe("qaida");
    expect(defaulted.learningPlan.title).toBe("Qaida");

    const tajweed = await caller.recitation.evaluate({ ...evaluateInput, learningLevel: "tajweed" });
    expect(tajweed.learningPlan.level).toBe("tajweed");
    expect(tajweed.learningPlan.boundary).toMatch(/qualified teacher/i);

    await expect(
      // @ts-expect-error "reading" was removed as a level
      caller.recitation.evaluate({ ...evaluateInput, learningLevel: "reading" }),
    ).rejects.toThrow();
  });

  // Verse-following: the tracker rides on the same alignment the word review
  // already produced, and is reported with every response so the Study view can
  // keep the learner's place.
  it("advances the tracked position after a clean recitation", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices();
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      totalAyahs: 7,
      nextAyahArabic: "الحمد لله رب العالمين",
    });

    expect(result.verseFollowing).toMatchObject({
      currentSurah: 1,
      currentAyah: 2,
      expectedWordIndex: 1,
      lastCompletedAyah: 1,
      state: "following",
      evidence: "strong",
      shouldAdvance: true,
      nextAyah: 3,
      reason: "ayah_completed",
    });
  });

  it("keeps the tracked position when a transcript only covers part of the ayah", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices({ transcript: "بسم الله" });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      totalAyahs: 7,
    });

    expect(result.verseFollowing).toMatchObject({
      currentAyah: 1,
      expectedWordIndex: 3,
      state: "following",
      shouldAdvance: false,
      reason: "partial_progress",
      lastCompletedAyah: null,
    });
  });

  it("carries the client's position forward so a resumed ayah is not restarted", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices({ transcript: "الرحمن الرحيم" });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      totalAyahs: 7,
      position: { expectedWordIndex: 3, lastCompletedAyah: null, state: "following", attemptsOnCurrentAyah: 1 },
    });

    expect(result.verseFollowing).toMatchObject({
      currentAyah: 2,
      lastCompletedAyah: 1,
      shouldAdvance: true,
      evidence: "strong",
    });
  });

  it("holds the tracked position when the review itself is unavailable", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");

    stubServices({ failTranscription: true });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      ayah: 3,
      totalAyahs: 7,
      position: { expectedWordIndex: 2, lastCompletedAyah: 2, state: "following", attemptsOnCurrentAyah: 0 },
    });

    expect(result.reviewStatus).toBe("unavailable");
    expect(result.verseFollowing).toMatchObject({
      currentAyah: 3,
      expectedWordIndex: 2,
      lastCompletedAyah: 2,
      state: "uncertain",
      evidence: "none",
      shouldAdvance: false,
      reason: "no_transcript",
    });
  });

  it("runs missing word, focused target, then full ayah without advancing from the word attempt", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const calls = stubServices({ transcript: ["الحمد لله العالمين", "ربي", "الحمد لله رب العالمين"] });
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.80"));

    const missing = await caller.recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      totalAyahs: 7,
      attemptScope: "ayah",
    });
    expect(missing.verseFollowing).toMatchObject({ shouldAdvance: false, reason: "mistake_to_correct" });
    expect(missing.correctionSession).toMatchObject({
      surah: 1,
      ayah: 2,
      targetWordIndex: 3,
      targetArabic: "رَبِّ",
      stage: "hear",
    });
    const heldPosition = {
      expectedWordIndex: missing.verseFollowing.expectedWordIndex,
      lastCompletedAyah: missing.verseFollowing.lastCompletedAyah,
      state: missing.verseFollowing.state,
      attemptsOnCurrentAyah: missing.verseFollowing.attemptsOnCurrentAyah,
    };

    const focused = await caller.recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      totalAyahs: 7,
      attemptScope: "word",
      correctionTarget: RABBI_TARGET,
      position: heldPosition,
    });
    expect(focused).toMatchObject({
      attemptScope: "word",
      recitationScoreScope: "word",
      focusedWordResult: { recognition: "recognised", reason: "target_recognised" },
      matchedCount: 1,
      totalWords: 1,
      corrections: [],
      correctionSession: {
        surah: 1,
        ayah: 2,
        targetWordIndex: 3,
        targetArabic: "رَبِّ",
        recognition: "recognised",
        stage: "recite-ayah",
        attemptsOnTarget: 1,
      },
      verseFollowing: {
        currentAyah: 2,
        lastCompletedAyah: null,
        shouldAdvance: false,
      },
    });
    expect(focused.note).toMatch(/does not calculate an ayah score/i);

    const complete = await caller.recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      totalAyahs: 7,
      attemptScope: "ayah",
      position: heldPosition,
    });
    expect(complete).toMatchObject({
      attemptScope: "ayah",
      recitationScoreScope: "ayah",
      correctionSession: null,
      verseFollowing: { shouldAdvance: true, currentAyah: 3, reason: "ayah_completed" },
    });
    // Coach feedback is deterministic now: no model is consulted for prose.
    expect(calls.filter(url => url.includes("/chat/completions"))).toHaveLength(0);
  });

  it("keeps the target when a focused transcript contains a different word", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    stubServices({ transcript: "الرحمن" });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      attemptScope: "word",
      correctionTarget: RABBI_TARGET,
    });

    expect(result).toMatchObject({
      focusedWordResult: { recognition: "not-recognised", reason: "different_word" },
      correctionSession: { targetWordIndex: 3, stage: "say-word", attemptsOnTarget: 1 },
      verseFollowing: { shouldAdvance: false, lastCompletedAyah: null },
    });
  });

  it.each([
    ["transcription failure", { failTranscription: true }, "transcription_failed"],
    ["no Arabic", { transcript: "background noise" }, "no_arabic_returned"],
  ] as const)("keeps the focused target uncertain after %s", async (_name, services, reason) => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    stubServices(services);
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      attemptScope: "word",
      correctionTarget: RABBI_TARGET,
    });

    expect(result).toMatchObject({
      recitationScoreScope: "none",
      focusedWordResult: { recognition: "unknown", reason },
      correctionSession: { targetWordIndex: 3, recognition: "unknown", stage: "say-word" },
      verseFollowing: { shouldAdvance: false, lastCompletedAyah: null },
    });
  });

  it.each([
    ["stale ayah", { ...RABBI_TARGET, ayah: 3 }],
    ["invalid word index", { ...RABBI_TARGET, targetWordIndex: 9 }],
  ])("rejects a focused %s before any provider call", async (_name, correctionTarget) => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const calls = stubServices({ transcript: "رب" });
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      attemptScope: "word",
      correctionTarget,
    });

    expect(result).toMatchObject({
      focusedWordResult: { recognition: "unknown", reason: "invalid_target" },
      correctionSession: null,
      verseFollowing: { shouldAdvance: false },
    });
    expect(calls).toEqual([]);
  });

  it("abstains when the target appears with unrelated extra words", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    stubServices({ transcript: "رب الرحمن" });
    const { appRouter } = await import("./routers");
    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      attemptScope: "word",
      correctionTarget: RABBI_TARGET,
    });

    expect(result).toMatchObject({
      recitationScoreScope: "none",
      focusedWordResult: { recognition: "unknown", reason: "ambiguous_transcript" },
      correctionSession: { stage: "say-word", recognition: "unknown" },
      verseFollowing: { shouldAdvance: false },
    });
  });

  it("increments focused attempts and never lets the acoustic evaluator clear the target", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("QURAN_EVALUATOR_URL", "https://quran-evaluator.example.test");
    const calls = stubServices({ quranEvaluator: true, transcript: "رب" });
    const { appRouter } = await import("./routers");
    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      attemptScope: "word",
      correctionTarget: { ...RABBI_TARGET, attemptsOnTarget: 2 },
    });

    expect(result.correctionSession).toMatchObject({ recognition: "recognised", attemptsOnTarget: 3 });
    expect(result.quranAwareReview.status).toBe("not_configured");
    expect(calls.some(url => url.includes("quran-evaluator"))).toBe(false);
  });

  it("preserves full-ayah abstention for an unrelated ayah", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    stubServices({ transcript: "إياك نعبد وإياك نستعين" });
    const { appRouter } = await import("./routers");
    const result = await appRouter.createCaller(callerContext).recitation.evaluate({
      ...evaluateInput,
      expectedArabic: FATIHA_2,
      ayah: 2,
      totalAyahs: 7,
      attemptScope: "ayah",
    });

    expect(result).toMatchObject({
      attemptScope: "ayah",
      recitationScoreScope: "ayah",
      correctionSession: null,
      verseFollowing: { state: "uncertain", shouldAdvance: false, reason: "too_little_evidence" },
    });
  });

  it("still returns a review when archiving fails", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "https://forge.example.test");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "forge-key");
    vi.stubEnv("RECITATION_ARCHIVE_AUDIO", "1");

    const calls = stubServices({ failStorage: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { appRouter } = await import("./routers");

    const result = await appRouter.createCaller(callerContext).recitation.evaluate(evaluateInput);

    expect(result.transcript).toBe(AYAH);
    expect(result.wordReviewAvailable).toBe(true);
    expect(calls).toContain("https://api.openai.com/v1/audio/transcriptions");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("allows normal anonymous reviews within the expensive-path limit", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    const calls = stubServices();
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.10"));

    await expect(caller.recitation.evaluate(evaluateInput)).resolves.toMatchObject({
      wordReviewAvailable: true,
    });

    expect(calls).toEqual([
      "https://api.openai.com/v1/audio/transcriptions",
    ]);
  });

  it("allows a complete short-surah pass, then rejects reviews above the burst limit before transcription, coaching, or archiving", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "https://forge.example.test");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "forge-key");
    vi.stubEnv("RECITATION_ARCHIVE_AUDIO", "1");

    const calls = stubServices();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.20"));

    // Al-Fatihah has seven ayahs. A normal hands-free pass plus several
    // immediate retries must not be blocked before a learner can finish it.
    for (let i = 0; i < 12; i++) {
      await expect(caller.recitation.evaluate(evaluateInput)).resolves.toMatchObject({ wordReviewAvailable: true });
    }
    await expect(caller.recitation.evaluate(evaluateInput)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });

    expect(calls.filter(url => url.includes("/audio/transcriptions"))).toHaveLength(12);
    // Coach feedback is deterministic now: no model is consulted for prose.
    expect(calls.filter(url => url.includes("/chat/completions"))).toHaveLength(0);
    expect(calls.filter(url => url.includes("/storage/"))).toHaveLength(12);
    expect(warn).toHaveBeenCalledWith("[recitation] evaluate rate limited", expect.objectContaining({
      identityType: "ip",
      window: "burst",
    }));
    warn.mockRestore();
  });

  it("keeps separate client identities on separate counters", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices();
    const { appRouter } = await import("./routers");
    const firstClient = appRouter.createCaller(contextForClient("203.0.113.30"));
    const secondClient = appRouter.createCaller(contextForClient("203.0.113.31"));

    for (let i = 0; i < 12; i++) {
      await expect(firstClient.recitation.evaluate(evaluateInput)).resolves.toMatchObject({ wordReviewAvailable: true });
    }

    await expect(secondClient.recitation.evaluate(evaluateInput)).resolves.toMatchObject({
      wordReviewAvailable: true,
    });
  });

  it("uses authenticated user identity when present", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices();
    const { appRouter } = await import("./routers");
    const signedIn = appRouter.createCaller(contextForClient("203.0.113.40", 42));

    for (let i = 0; i < 8; i++) {
      await expect(signedIn.recitation.evaluate(evaluateInput)).resolves.toMatchObject({ wordReviewAvailable: true });
    }
    await expect(signedIn.recitation.evaluate(evaluateInput)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
  });

  it("does not trust fake client IP headers outside Vercel", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices();
    const { appRouter } = await import("./routers");
    const context = contextForClient("203.0.113.50");
    context.req.headers["x-forwarded-for"] = "198.51.100.1";
    const caller = appRouter.createCaller(context);

    for (let i = 0; i < 12; i++) {
      context.req.headers["x-forwarded-for"] = `198.51.100.${i + 1}`;
      await expect(caller.recitation.evaluate(evaluateInput)).resolves.toMatchObject({ wordReviewAvailable: true });
    }

    context.req.headers["x-forwarded-for"] = "198.51.100.99";
    await expect(caller.recitation.evaluate(evaluateInput)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
  });

  it("rejects malformed audio before expensive work", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");

    const calls = stubServices();
    const { appRouter } = await import("./routers");

    await expect(
      appRouter.createCaller(contextForClient("203.0.113.60")).recitation.evaluate({
        ...evaluateInput,
        audioBase64: "!!!!!!!!!!!!!!!!!!!!",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(calls).toEqual([]);
  });

  it("rejects oversized audio before expensive work", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");

    const calls = stubServices();
    const { appRouter } = await import("./routers");

    await expect(
      appRouter.createCaller(contextForClient("203.0.113.61")).recitation.evaluate({
        ...evaluateInput,
        audioBase64: Buffer.alloc(MAX_AUDIO_BYTES + 1, 7).toString("base64"),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(calls).toEqual([]);
  });

  it("does not emit sensitive recording or transcript content in rate-limit logs", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", "");
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");

    stubServices({ transcript: AYAH });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.70"));

    for (let i = 0; i < 12; i++) {
      await caller.recitation.evaluate(evaluateInput);
    }
    await expect(caller.recitation.evaluate(evaluateInput)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });

    const serializedLogs = JSON.stringify(warn.mock.calls);
    expect(serializedLogs).not.toContain(evaluateInput.audioBase64);
    expect(serializedLogs).not.toContain(AYAH);
    warn.mockRestore();
  });
});

describe("recitation.evaluateWithTutor", () => {
  const audioAttempt = {
    audioBase64: evaluateInput.audioBase64,
    mimeType: evaluateInput.mimeType,
    learningLevel: "qaida" as const,
    uiLanguage: "en" as const,
    attemptScope: "ayah" as const,
  };

  async function startTutor(caller: ReturnType<typeof import("./routers")["appRouter"]["createCaller"]>) {
    const turn = await caller.tutor.start({
      mode: "guided-recitation",
      surah: 1,
      ayah: 2,
      totalAyahs: 7,
      learnerLanguage: "en",
    });
    return turn.session;
  }

  function reference(session: { sessionId: string; revision: number }) {
    return { sessionId: session.sessionId, revision: session.revision };
  }

  it("drives the exact missing word, focused retry, and corrected ayah sequence from trusted evaluation", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const calls = stubServices({ transcript: ["الحمد لله العالمين", "ربي", "الحمد لله رب العالمين"] });
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.81"));
    const initial = await startTutor(caller);

    const missing = await caller.recitation.evaluateWithTutor({
      session: reference(initial),
      attempt: audioAttempt,
    });
    expect(missing.recitation).toMatchObject({
      attemptScope: "ayah",
      verseFollowing: { currentAyah: 2, shouldAdvance: false, reason: "mistake_to_correct" },
      correctionSession: { targetWordIndex: 3, targetArabic: "رَبِّ", stage: "hear" },
    });
    expect(missing.tutor).toMatchObject({
      status: "updated",
      session: {
        ayah: 2,
        lastCompletedAyah: null,
        phase: "correcting-word",
        activeCorrection: { targetWordIndex: 3, targetArabic: "رَبِّ" },
      },
      action: { kind: "play-target-word", targetWordIndex: 3, targetArabic: "رَبِّ", canAdvance: false },
    });
    if (!missing.tutor.session) throw new Error("Expected the correction tutor session");

    const focused = await caller.recitation.evaluateWithTutor({
      session: reference(missing.tutor.session),
      attempt: { ...audioAttempt, attemptScope: "word" },
    });
    expect(focused.recitation).toMatchObject({
      attemptScope: "word",
      recitationScoreScope: "word",
      focusedWordResult: { recognition: "recognised", reason: "target_recognised" },
      correctionSession: {
        targetWordIndex: 3,
        targetArabic: "رَبِّ",
        recognition: "recognised",
        stage: "recite-ayah",
      },
      verseFollowing: { currentAyah: 2, lastCompletedAyah: null, shouldAdvance: false },
    });
    expect(focused.tutor).toMatchObject({
      status: "updated",
      session: { ayah: 2, lastCompletedAyah: null, phase: "recite-ayah" },
      action: { kind: "ask-full-ayah", reason: "target-recognised", canAdvance: false },
    });
    if (!focused.tutor.session) throw new Error("Expected the full-ayah retry tutor session");

    const complete = await caller.recitation.evaluateWithTutor({
      session: reference(focused.tutor.session),
      attempt: audioAttempt,
    });
    expect(complete.recitation).toMatchObject({
      attemptScope: "ayah",
      correctionSession: null,
      verseFollowing: { currentAyah: 3, lastCompletedAyah: 2, shouldAdvance: true, reason: "ayah_completed" },
    });
    expect(complete.tutor).toMatchObject({
      status: "updated",
      session: { ayah: 3, lastCompletedAyah: 2, phase: "listening", activeCorrection: null },
      action: { kind: "continue-recitation", reason: "ayah-completed", canAdvance: true },
    });

    expect(calls.filter(url => url.includes("/audio/transcriptions"))).toHaveLength(3);
    expect(calls.filter(url => url.includes("/verses/by_chapter/1?"))).toHaveLength(1);
  });

  /* Phone test, 23 Dec: 1:5 without وَإِيَّاكَ. The teacher taught نَعْبُدُ instead, and
     then asked for that one word for ever, because it was never made out. */
  describe("1:5 recited without وَإِيَّاكَ", () => {
    const SKIPPED = "إياك نعبدو نستعين";
    const WHOLE = "إياك نعبد وإياك نستعين";

    async function lesson(address: string, transcript: string[]) {
      vi.stubEnv("OPENAI_API_KEY", "test-key");
      stubServices({ transcript });
      const { appRouter } = await import("./routers");
      const caller = appRouter.createCaller(contextForClient(address));
      let session = (await caller.tutor.start({ mode: "guided-recitation", surah: 1, ayah: 5, totalAyahs: 7, learnerLanguage: "en" })).session;
      return async (attemptScope: "ayah" | "word") => {
        const answer = await caller.recitation.evaluateWithTutor({ session: reference(session), attempt: { ...audioAttempt, attemptScope } });
        if (answer.tutor.status !== "updated" || !answer.recitation) throw new Error(`not judged: ${answer.tutor.status}`);
        session = answer.tutor.session;
        return { ...answer, tutor: answer.tutor, recitation: answer.recitation };
      };
    }

    it("teaches the omitted word, not the one before it that was heard differently", async () => {
      const recite = await lesson("203.0.113.91", [SKIPPED]);
      const { tutor } = await recite("ayah");
      expect(tutor.action).toMatchObject({ kind: "play-target-word", targetWordIndex: 3, targetArabic: FATIHA[4].split(" ")[2], canAdvance: false });
      expect(tutor.session).toMatchObject({ ayah: 5, lastCompletedAyah: null });
    });

    it.each([
      ["unclear", "لا أعرف ماذا أفعل", "recitation-uncertain"],
      ["another word", "نعمودو", "target-not-recognised"],
    ])("goes on to the whole ayah when the word alone keeps coming back as %s", async (_name, heard, reason) => {
      const recite = await lesson("203.0.113.92", [SKIPPED, heard, heard, heard, SKIPPED, heard, heard, heard, WHOLE]);
      await recite("ayah");
      for (const round of [1, 2]) {
        const first = await recite("word");
        expect(first.tutor.session.phase, `round ${round}`).toBe("correcting-word");
        // The recording again, rather than the same request in silence.
        expect((await recite("word")).tutor.action).toMatchObject({ kind: "play-target-word", reason, targetWordIndex: 3 });

        const third = await recite("word");
        expect(third.tutor.action).toMatchObject({ kind: "ask-full-ayah", reason, canAdvance: false, nextChannel: "listen-for-full-ayah" });
        expect(third.recitation.nextStep).toBe(en.strings["tutor.reciteFullAyah"]);
        expect(third.recitation.spokenGuidanceKey).toEqual({ key: "tutor.reciteFullAyah" });
        // Nothing was accepted: the word is not heard, and the ayah not done.
        expect(third.tutor.session).toMatchObject({ ayah: 5, lastCompletedAyah: null, expectedWordIndex: 1, activeCorrection: { recognition: expect.not.stringMatching(/^recognised$/) } });
        if (round === 1) {
          // Still without the word: still not accepted, and it is taught again.
          const again = await recite("ayah");
          expect(again.tutor.action).toMatchObject({ kind: "play-target-word", targetWordIndex: 3, canAdvance: false });
          expect(again.tutor.session).toMatchObject({ ayah: 5, lastCompletedAyah: null });
        }
      }
      expect((await recite("ayah")).tutor.session).toMatchObject({ ayah: 6, lastCompletedAyah: 5, activeCorrection: null });
    });

    /* Phone retest, 23 Dec, at 453d0a6: "couldn't match", and no word named.
       The opening word garbled was enough to hide the omission. */
    it.each(["هياك نعبد نستعين", "فياك نعبد نستعين", "8-إياك نعبدنا استعين", "نعبد نستعين"])(
      "names the omitted word when the opening word was not made out: %s", async (heard) => {
        const recite = await lesson("203.0.113.94", [heard, WHOLE]);
        const { tutor } = await recite("ayah");
        expect(tutor.action).toMatchObject({ kind: "play-target-word", targetWordIndex: 3, canAdvance: false });
        expect(tutor.session).toMatchObject({ ayah: 5, lastCompletedAyah: null });
      });

    it("does not take the omitted word on its own for the ayah after moving on", async () => {
      const recite = await lesson("203.0.113.93", [SKIPPED, "نعمودو", "نعمودو", "نعمودو", "وإياك", "وإياك نستعين"]);
      await recite("ayah");
      for (let tries = 0; tries < 3; tries += 1) await recite("word");
      for (let tries = 0; tries < 2; tries += 1) {
        const { tutor } = await recite("ayah");
        expect(tutor.session).toMatchObject({ ayah: 5, lastCompletedAyah: null });
        if (tutor.session.phase === "correcting-word") break;
      }
    });
  });

  it("rejects client-supplied Quran context and correction targets at the schema boundary", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const calls = stubServices({ transcript: "رب" });
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.82"));
    const initial = await startTutor(caller);

    await expect(caller.recitation.evaluateWithTutor({
      session: reference(initial),
      attempt: {
        ...audioAttempt,
        expectedArabic: "forged",
        correctionTarget: RABBI_TARGET,
      },
    } as never)).rejects.toThrow(/Unrecognized keys/);
    expect(calls).toEqual([]);
  });

  it("rejects a stale tutor revision before transcription", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const calls = stubServices();
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.83"));
    const initial = await startTutor(caller);
    await caller.tutor.turn({
      session: reference(initial),
      event: { type: "intent", intent: "start" },
    });

    const stale = await caller.recitation.evaluateWithTutor({
      session: reference(initial),
      attempt: audioAttempt,
    });
    expect(stale).toMatchObject({
      recitation: null,
      tutor: {
        status: "stale",
        accepted: false,
        session: { revision: 1, ayah: 2, lastCompletedAyah: null },
        action: { kind: "refresh-session", canAdvance: false },
      },
    });
    expect(calls).toEqual([]);
  });

  it("never recreates a lost tutor session or evaluates its recording", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const calls = stubServices();
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.84"));
    const initial = await startTutor(caller);
    resetLiveTutorSessionsForTests();

    const lost = await caller.recitation.evaluateWithTutor({
      session: reference(initial),
      attempt: audioAttempt,
    });
    expect(lost).toEqual({
      recitation: null,
      outcome: null,
      tutor: {
        status: "lost",
        accepted: false,
        session: null,
        action: { kind: "refresh-session", reason: "lost-session", nextChannel: "do-not-listen", canAdvance: false },
      },
    });
    expect(calls).toEqual([]);
  });

  it("holds the trusted Quran position when ASR hallucinates unrelated Arabic subtitle credits", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    // Exact real-device failure observed on Al-Fatihah 1:3. The provider
    // returned structurally valid Arabic, but it was unrelated subtitle-credit
    // text rather than learner evidence.
    stubServices({ transcript: "توقيت وترجمة نانسي قنقر" });
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(contextForClient("203.0.113.85"));
    const initial = await startTutor(caller);

    const uncertain = await caller.recitation.evaluateWithTutor({
      session: reference(initial),
      attempt: audioAttempt,
    });
    expect(uncertain.recitation).toMatchObject({
      transcript: "توقيت وترجمة نانسي قنقر",
      reviewStatus: "available",
      matchedCount: 0,
      verseFollowing: {
        currentAyah: 2,
        lastCompletedAyah: null,
        shouldAdvance: false,
        evidence: "weak",
        reason: "too_little_evidence",
        correctionFocus: null,
      },
    });
    expect(uncertain.tutor).toMatchObject({
      status: "updated",
      session: { ayah: 2, lastCompletedAyah: null, phase: "waiting" },
      action: { kind: "hold-uncertain", canAdvance: false },
    });
  });
});

describe("recitation.ingestChunk", () => {
  it("carries a typed session across finalized chunk requests", async () => {
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(callerContext);
    const session = {
      sessionId: "router-session",
      surah: 1,
      currentAyah: 1,
      expectedWordIndex: 1,
      lastCompletedAyah: null,
      trackerState: "following" as const,
      attemptsOnCurrentAyah: 0,
      chunkCount: 0,
      lastAcceptedTranscriptSegment: "",
      recentCorrectionFocus: null,
      currentAyahTranscript: "",
      processedChunkIds: [],
    };

    const first = await caller.recitation.ingestChunk({
      session,
      expectedAyahArabic: "الحمد لله رب العالمين",
      transcriptChunk: "الحمد لله",
      stability: "final",
      totalAyahs: 7,
      chunkId: "chunk-1",
    });
    const second = await caller.recitation.ingestChunk({
      session: first.session,
      expectedAyahArabic: "الحمد لله رب العالمين",
      transcriptChunk: "رب العالمين",
      stability: "final",
      totalAyahs: 7,
      chunkId: "chunk-2",
    });

    expect(first.session.expectedWordIndex).toBe(3);
    expect(second).toMatchObject({ accepted: true, guidance: "ayah_advanced" });
    expect(second.session).toMatchObject({ currentAyah: 2, lastCompletedAyah: 1, chunkCount: 2 });
  });

  it("does not persist an interim router chunk", async () => {
    const { appRouter } = await import("./routers");
    const caller = appRouter.createCaller(callerContext);
    const session = {
      sessionId: "router-interim", surah: 1, currentAyah: 1, expectedWordIndex: 1,
      lastCompletedAyah: null, trackerState: "following" as const, attemptsOnCurrentAyah: 0,
      chunkCount: 0, lastAcceptedTranscriptSegment: "", recentCorrectionFocus: null,
      currentAyahTranscript: "", processedChunkIds: [],
    };
    const result = await caller.recitation.ingestChunk({
      session, expectedAyahArabic: "الحمد لله رب العالمين", transcriptChunk: "الحمد لله رب العالمين",
      stability: "interim", totalAyahs: 7,
    });
    expect(result.accepted).toBe(false);
    expect(result.session).toEqual(session);
  });
});
