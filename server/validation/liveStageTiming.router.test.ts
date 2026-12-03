/**
 * Router-level regression tests for live pilot Slice 1 stage timing: real
 * `recitation.ingestLiveAudio` requests inside an active staff validation run
 * record one bounded, privacy-safe `live.stage-timing` event per request —
 * interim and finalized, success and failure, applied and replayed — while
 * ordinary requests record nothing and get identical responses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "../_core/context";
import { resetContinuousTutorStreamsForTests } from "../continuousTutor";
import { resetRecitationRateLimitForTests } from "../recitationRateLimit";
import { resetLiveTutorSessionsForTests } from "../tutorRouter";
import {
  resetValidationRunsForTests,
  VALIDATION_RUN_HEADER,
} from "./liveObservation";

const FATIHA = [
  "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ",
  "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ",
  "ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ",
  "مَـٰلِكِ يَوْمِ ٱلدِّينِ",
  "إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ",
  "ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ",
  "صِرَٰطَ ٱلَّذِينَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ ٱلْمَغْضُوبِ عَلَيْهِمْ وَلَا ٱلضَّآلِّينَ",
];

const originalFetch = global.fetch;

beforeEach(() => {
  resetContinuousTutorStreamsForTests();
  resetLiveTutorSessionsForTests();
  resetRecitationRateLimitForTests();
  resetValidationRunsForTests();
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  vi.stubEnv("QURAN_EVALUATOR_URL", "");
  vi.stubEnv("QURAN_EVALUATOR_API_KEY", "");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_URL", "");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", "");
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.unstubAllEnvs();
  vi.resetModules();
  resetValidationRunsForTests();
});

function stubServices(transcripts: string[]) {
  const remaining = [...transcripts];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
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
    if (url.includes("/audio/transcriptions")) {
      return new Response(JSON.stringify({
        task: "transcribe",
        language: "ar",
        duration: 1,
        text: remaining.shift() ?? "",
        segments: [],
      }), { status: 200 });
    }
    if (url.includes("/chat/completions")) {
      return new Response(JSON.stringify({
        id: "chatcmpl-live",
        created: 0,
        model: "gpt-5-mini",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: JSON.stringify({
              encouragement: "Keep going.",
              nextStep: "Continue at the current place.",
              spokenGuidance: "Continue at the current place.",
            }),
          },
          finish_reason: "stop",
        }],
      }), { status: 200 });
    }
    throw new Error(`Unexpected request to ${url}`);
  }) as unknown as typeof fetch;
}

type EvaluatorCall = { headers: Record<string, string>; body: Record<string, unknown> };

/**
 * Like stubServices, plus a Quran acoustic evaluator that answers the way the
 * RunPod service does: an abstaining learner review whose `measurements`
 * carry aligned Quran words and Muaalem shadow aggregates.
 */
function stubServicesWithEvaluator(transcripts: string[]): EvaluatorCall[] {
  stubServices(transcripts);
  const base = global.fetch;
  const calls: EvaluatorCall[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("https://evaluator.example.test/")) {
      calls.push({
        headers: { ...(init?.headers as Record<string, string>) },
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({
        status: "abstained",
        provider: "quran-acoustic-prototype",
        confidence: 0.4,
        summary: null,
        findings: [],
        measurements: {
          audioDurationMs: 2100,
          alignmentConfidence: 0.4,
          words: [{ wordIndex: 1, arabic: "ٱلْحَمْدُ", startMs: 0, endMs: 400 }],
          uncertainRegions: [],
          shadow: {
            status: "available",
            provider: "muaalem-shadow",
            modelId: "obadx/muaalem-model-v3_2",
            decodedLevelCount: 2,
            phonemeTokenCount: 5,
            averagePosterior: 0.85,
            latencyMs: 640,
            tokens: ["ا", "ل", "ح"],
          },
        },
      }), { status: 200 });
    }
    return base(input, init);
  }) as unknown as typeof fetch;
  return calls;
}

function context(opts: { runId?: string; requestId?: string } = {}): TrpcContext {
  const headers: Record<string, string> = {};
  if (opts.runId) headers[VALIDATION_RUN_HEADER] = opts.runId;
  return {
    req: { headers, socket: { remoteAddress: "203.0.113.90" } },
    res: {},
    requestId: opts.requestId,
    user: {
      id: 91,
      openId: "validation-user",
      name: null,
      email: null,
      loginMethod: null,
      role: "user",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
  } as TrpcContext;
}

function reference(session: { sessionId: string; revision: number }) {
  return { sessionId: session.sessionId, revision: session.revision };
}

function audio(sequence: number) {
  return Buffer.alloc(64, sequence).toString("base64");
}

function liveInput(input: {
  streamId: string;
  session: { sessionId: string; revision: number };
  sequence: number;
  chunkId?: string;
  turnId?: string;
  turnComplete?: boolean;
  transcriptStability?: "interim" | "final";
}) {
  return {
    session: input.session,
    streamId: input.streamId,
    turnId: input.turnId ?? "turn-1",
    chunkId: input.chunkId ?? `chunk-${input.sequence}`,
    sequence: input.sequence,
    attemptScope: "ayah" as const,
    stability: input.transcriptStability ?? "interim" as const,
    turnComplete: input.turnComplete ?? false,
    captureStartedAtMs: 1_000 + input.sequence * 100,
    captureEndedAtMs: 1_050 + input.sequence * 100,
    audioBase64: audio(input.sequence),
    mimeType: "audio/webm" as const,
    learningLevel: "qaida" as const,
    uiLanguage: "en" as const,
  };
}

type Router = typeof import("../routers")["appRouter"];
type Caller = ReturnType<Router["createCaller"]>;

/**
 * Dynamic module setup. The suite resets the module registry between tests
 * (matching liveRecitation.router.test.ts), so the router and the validation
 * registry must be imported together here — otherwise the run activated on
 * one module instance would be invisible to the router's instance.
 */
async function setup() {
  const { appRouter } = await import("../routers");
  const liveObservation = await import("./liveObservation");
  const { createRunId } = await import("./validationRun");
  return { appRouter, liveObservation, createRunId };
}

async function start(caller: Caller) {
  const tutor = await caller.tutor.start({
    mode: "guided-recitation",
    surah: 1,
    ayah: 2,
    totalAyahs: 7,
    learnerLanguage: "en",
  });
  const live = await caller.recitation.startLive({ session: reference(tutor.session) });
  if (!live.stream) throw new Error("Expected a live stream");
  return { tutor, stream: live.stream };
}

type StageEvent = { attemptId: string | null; correlationId: string | null; details: Record<string, any> };

/** Wraps the current fetch stub so individual services can be failed on demand. */
function failable() {
  const base = global.fetch;
  const flags = { transcription: false, quranApi: false };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (flags.transcription && url.includes("/audio/transcriptions")) {
      return new Response("upstream exploded with ٱلْحَمْدُ", { status: 500 });
    }
    if (flags.quranApi && url.includes("api.quran.com")) throw new Error("network down");
    return base(input, init);
  }) as unknown as typeof fetch;
  return flags;
}

async function stagedRun() {
  const mods = await setup();
  const runId = mods.createRunId();
  mods.liveObservation.activateValidationRun(runId);
  const caller = mods.appRouter.createCaller(context({ runId, requestId: "req_stage_1" }));
  const started = await start(caller);
  const base = { streamId: started.stream.streamId, session: reference(started.tutor.session) };
  const stageEvents = () =>
    (mods.liveObservation.getActiveValidationRun(runId)?.ledger.eventsOfType("live.stage-timing") ?? []) as StageEvent[];
  const ledger = () => mods.liveObservation.getActiveValidationRun(runId)!.ledger;
  return { ...mods, runId, caller, started, base, stageEvents, ledger };
}

/** Capture times on the real clock, so cross-clock estimates are plausible. */
function realCapture(input: ReturnType<typeof liveInput>, endedAgoMs = 300, spanMs = 1_200) {
  const end = Date.now() - endedAgoMs;
  return { ...input, captureStartedAtMs: end - spanMs, captureEndedAtMs: end };
}

describe("live stage timing (pilot Slice 1)", () => {
  it("records interim stages: transcription, tracker, commit; no evaluator or alignment", async () => {
    stubServices(["الحمد"]);
    const { caller, base, stageEvents } = await stagedRun();
    const response = await caller.recitation.ingestLiveAudio(realCapture(liveInput({ ...base, sequence: 1, turnId: "turn-int" })));
    expect(response.acknowledgement).toMatchObject({ status: "applied", appliedSequence: 1 });

    const [event] = stageEvents();
    expect(event.attemptId).toBe("turn-int");
    expect(event.correlationId).toBe("req_stage_1");
    expect(event.details).toMatchObject({
      schema: "quran.validation.live-stages.v1",
      route: "live-interim",
      outcome: "applied",
      acknowledgementStatus: "applied",
      appliedSequence: 1,
      sequence: 1,
      recognitionStatus: "transcribed",
      stages: {
        requestReceived: { outcome: "succeeded", startOffsetMs: 0, durationMs: 0 },
        transcription: { outcome: "succeeded" },
        tracker: { outcome: "succeeded" },
        commit: { outcome: "succeeded" },
        response: { outcome: "succeeded" },
        evaluator: { outcome: "not-run", durationMs: null },
        alignment: { outcome: "not-run", durationMs: null },
        decision: { outcome: "not-run" },
      },
      clientCapture: { captureDurationMs: 1_200, captureDurationReason: null },
      captureEndToServer: { quality: "estimated", reason: null },
      captureEndToDecision: { quality: "estimated", reason: null },
    });
    const d = event.details;
    for (const name of ["transcription", "tracker", "commit", "response"]) {
      expect(d.stages[name].durationMs).toEqual(expect.any(Number));
      expect(d.stages[name].durationMs).toBeGreaterThanOrEqual(0);
    }
    // Stages happen in order on the interim route.
    expect(d.stages.tracker.startOffsetMs).toBeGreaterThanOrEqual(d.stages.transcription.startOffsetMs);
    expect(d.stages.commit.startOffsetMs).toBeGreaterThanOrEqual(d.stages.tracker.startOffsetMs);
    expect(d.captureEndToServer.ms).toBeGreaterThanOrEqual(0);
    expect(d.captureEndToDecision.ms).toBeGreaterThanOrEqual(d.captureEndToServer.ms);
  });

  it("records finalized stages with transcription and evaluator overlapping, then alignment and decision", async () => {
    vi.stubEnv("QURAN_EVALUATOR_URL", "https://evaluator.example.test");
    stubServicesWithEvaluator([FATIHA[1]]);
    const { caller, base, stageEvents, ledger } = await stagedRun();
    const input = realCapture(liveInput({
      ...base, sequence: 1, turnId: "turn-final", turnComplete: true, transcriptStability: "final",
    }));
    const response = await caller.recitation.ingestLiveAudio(input);
    expect(response.acknowledgement.status).toBe("applied");

    const [event] = stageEvents();
    const d = event.details;
    expect(d).toMatchObject({
      route: "live-final",
      outcome: "applied",
      stages: {
        transcription: { outcome: "succeeded" },
        evaluator: { outcome: "abstained" },
        alignment: { outcome: "succeeded" },
        decision: { outcome: "succeeded" },
        commit: { outcome: "succeeded" },
        tracker: { outcome: "not-run" },
      },
    });
    // Parallel, not serial: both stages begin before either can have finished.
    // A stage's start offset and duration are each rounded to whole ms on
    // their own, so a reconstructed end (start + duration) can sit up to 1 ms
    // from the true end. Comparisons against a reconstructed end allow that;
    // start-to-start comparisons stay exact (rounding preserves their order).
    const ROUNDING_TOLERANCE_MS = 1;
    const transcriptionEnd = d.stages.transcription.startOffsetMs + d.stages.transcription.durationMs;
    const evaluatorEnd = d.stages.evaluator.startOffsetMs + d.stages.evaluator.durationMs;
    expect(d.stages.evaluator.startOffsetMs).toBeLessThanOrEqual(d.stages.transcription.startOffsetMs);
    expect(d.stages.transcription.startOffsetMs).toBeLessThanOrEqual(evaluatorEnd + ROUNDING_TOLERANCE_MS);
    expect(d.stages.alignment.startOffsetMs).toBeGreaterThanOrEqual(transcriptionEnd - ROUNDING_TOLERANCE_MS);

    // Client capture timing also reaches the finalized attempt diagnostics.
    const [diagnostics] = ledger().eventsOfType("attempt.diagnostics");
    expect(diagnostics.details).toMatchObject({
      acknowledgementStatus: "applied",
      appliedSequence: 1,
      clientCapture: {
        captureStartedAtMs: input.captureStartedAtMs,
        captureEndedAtMs: input.captureEndedAtMs,
        captureDurationMs: 1_200,
      },
    });
  });

  it("records a transcription failure as a failed stage with a stable code, response unchanged", async () => {
    stubServices(["الحمد"]);
    const flags = failable();
    const { caller, base, stageEvents } = await stagedRun();
    flags.transcription = true;
    const response = await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 1 }));
    expect(response).toMatchObject({ acknowledgement: { status: "applied" }, recognitionStatus: "unavailable" });

    const [event] = stageEvents();
    expect(event.details).toMatchObject({
      outcome: "applied",
      recognitionStatus: "unavailable",
      stages: {
        transcription: { outcome: "failed", errorCode: "TRANSCRIPTION_FAILED" },
        tracker: { outcome: "succeeded" },
      },
    });
    expect(JSON.stringify(event)).not.toContain("upstream exploded");
  });

  it.each([false, true])(
    "records a thrown procedure failure by tRPC code only (finalized=%s)",
    async (finalized) => {
      stubServices(["الحمد"]);
      const flags = failable();
      const { caller, base, stageEvents } = await stagedRun();
      const { clearQuranCache } = await import("../quranApi");
      clearQuranCache();
      flags.quranApi = true;
      await expect(caller.recitation.ingestLiveAudio(liveInput({
        ...base, sequence: 1, turnId: "turn-fail",
        ...(finalized ? { turnComplete: true, transcriptStability: "final" as const } : {}),
      }))).rejects.toMatchObject({ code: "BAD_GATEWAY" });

      const [event] = stageEvents();
      expect(event.attemptId).toBe("turn-fail");
      expect(event.details).toMatchObject({
        route: finalized ? "live-final" : "live-interim",
        outcome: "failed",
        errorCode: "BAD_GATEWAY",
        stages: {
          requestReceived: { outcome: "succeeded" },
          transcription: { outcome: "not-run" },
          commit: { outcome: "not-run" },
          response: { outcome: "failed" },
        },
      });
      expect(event.details).not.toHaveProperty("acknowledgementStatus");
      expect(JSON.stringify(event)).not.toContain("network down");
    },
  );

  it("records a malformed request (rejected before the procedure) as failed with BAD_REQUEST", async () => {
    stubServices([]);
    const { caller, base, stageEvents } = await stagedRun();
    await expect(caller.recitation.ingestLiveAudio({
      ...liveInput({ ...base, sequence: 1 }), audioBase64: "!!!!not-base64-audio!!!!",
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const [event] = stageEvents();
    expect(event.details).toMatchObject({ outcome: "failed", errorCode: "BAD_REQUEST", stages: { response: { outcome: "failed" } } });
    expect(JSON.stringify(event)).not.toContain("not-base64-audio");
  });

  it("records a duplicate replay without transcription and with the replayed appliedSequence", async () => {
    stubServices(["الحمد", "الحمد لله"]);
    const { caller, base, stageEvents, ledger } = await stagedRun();
    await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 1, chunkId: "chunk-a" }));
    const replay = await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 2, chunkId: "chunk-a" }));
    expect(replay.acknowledgement).toMatchObject({ status: "duplicate", appliedSequence: 1 });

    const events = stageEvents();
    expect(events).toHaveLength(2);
    expect(events[1].details).toMatchObject({
      outcome: "duplicate",
      acknowledgementStatus: "duplicate",
      appliedSequence: 1,
      sequence: 2,
      stages: {
        transcription: { outcome: "not-run" },
        tracker: { outcome: "not-run" },
        commit: { outcome: "not-run" },
        response: { outcome: "succeeded" },
      },
    });
    const checkpoints = ledger().eventsOfType("position.checkpoint");
    expect(checkpoints.at(-1)!.details).toMatchObject({ acknowledgementStatus: "duplicate", appliedSequence: 1 });
  });

  it.each(["out-of-order", "stale", "lost-stream"] as const)(
    "records the %s acknowledgement on the stage event and checkpoint context",
    async (status) => {
      stubServices(["الحمد", "الحمد لله"]);
      const { caller, base, stageEvents } = await stagedRun();
      await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 1 }));
      const request = status === "out-of-order"
        ? liveInput({ ...base, sequence: 5 })
        : status === "stale"
          ? liveInput({ ...base, session: { ...base.session, revision: base.session.revision + 7 }, sequence: 2 })
          : liveInput({ ...base, streamId: "00000000-0000-4000-8000-000000000000", sequence: 2 });
      const response = await caller.recitation.ingestLiveAudio(request);
      expect(response.acknowledgement.status).toBe(status);
      const last = stageEvents().at(-1)!;
      expect(last.details).toMatchObject({
        outcome: status,
        acknowledgementStatus: status,
        appliedSequence: response.acknowledgement.appliedSequence,
        stages: { transcription: { outcome: "not-run" }, commit: { outcome: "not-run" } },
      });
    },
  );

  it("nulls implausible capture-to-server estimates with a clock-quality reason instead of clamping", async () => {
    stubServices(["الحمد", "الحمد لله"]);
    const { caller, base, stageEvents } = await stagedRun();
    // Default fixture capture times sit near the epoch: decades of "delay".
    await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 1 }));
    // A client clock running ahead of the server: negative skew.
    const ahead = Date.now() + 60_000;
    await caller.recitation.ingestLiveAudio({
      ...liveInput({ ...base, sequence: 2 }), captureStartedAtMs: ahead - 500, captureEndedAtMs: ahead,
    });
    const [epochish, skewed] = stageEvents();
    expect(epochish.details.captureEndToServer).toEqual({ ms: null, quality: "unavailable", reason: "implausible-delay" });
    expect(epochish.details.captureEndToDecision).toEqual({ ms: null, quality: "unavailable", reason: "implausible-delay" });
    expect(skewed.details.captureEndToServer).toEqual({ ms: null, quality: "unavailable", reason: "negative-skew" });
    expect(skewed.details.captureEndToDecision).toEqual({ ms: null, quality: "unavailable", reason: "negative-skew" });
    // The client capture timestamps are still persisted verbatim.
    expect(skewed.details.clientCapture).toMatchObject({ captureStartedAtMs: ahead - 500, captureEndedAtMs: ahead, captureDurationMs: 500 });
  });

  it("keeps audio, transcripts, Quran text, secrets and identity out of the whole ledger", async () => {
    vi.stubEnv("QURAN_EVALUATOR_URL", "https://evaluator.example.test");
    vi.stubEnv("QURAN_EVALUATOR_API_KEY", "evaluator-secret-key");
    stubServicesWithEvaluator(["الحمد", FATIHA[1]]);
    const { caller, base, ledger, runId, liveObservation } = await stagedRun();
    await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 1 }));
    await caller.recitation.ingestLiveAudio(liveInput({
      ...base, sequence: 2, turnId: "turn-2", turnComplete: true, transcriptStability: "final",
    }));
    expect(ledger().eventsOfType("live.stage-timing")).toHaveLength(2);
    const serialized = JSON.stringify(liveObservation.exportValidationRun(runId));
    expect(serialized).not.toMatch(/[؀-ۿ]/);
    for (const forbidden of [audio(1), audio(2), "test-key", "evaluator-secret-key", "validation-user", "203.0.113.90"]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("is a no-op for ordinary sessions: no scope, no ledger events, identical responses", async () => {
    const transcripts = ["الحمد", "الحمد لله", "الحمد لله العالمين", "الحمد لله العالمين"];
    // Full responses, with only per-process identifiers and wall-clock
    // stamps masked: everything the learner's client reads must match.
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const SERVER_STAMPS = new Set(["recognitionResultAtMs", "omissionConfirmedAtMs", "tutorActionAtMs", "updatedAt", "createdAt"]);
    const normalize = (value: unknown, key = ""): unknown => {
      if (typeof value === "string" && UUID.test(value)) return "<uuid>";
      if (SERVER_STAMPS.has(key) && value !== null) return "<server-time>";
      if (Array.isArray(value)) return value.map((item) => normalize(item));
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, k)]));
      }
      return value;
    };
    const comparable = (r: unknown) => normalize(r) as Record<string, unknown>;
    const drive = async (caller: Caller) => {
      const started = await start(caller);
      const b = { streamId: started.stream.streamId, session: reference(started.tutor.session) };
      const out = [];
      for (let sequence = 1; sequence <= 4; sequence++) {
        out.push(comparable(await caller.recitation.ingestLiveAudio(liveInput({ ...b, sequence }))));
      }
      out.push(comparable(await caller.recitation.ingestLiveAudio(liveInput({ ...b, sequence: 5, chunkId: "chunk-4" }))));
      return out;
    };

    stubServices(transcripts);
    const ordinaryMods = await setup();
    const scopeSpy = vi.spyOn(ordinaryMods.liveObservation, "createValidationAttemptScope");
    const ordinary = await drive(ordinaryMods.appRouter.createCaller(context({ requestId: "req_plain" })));
    expect(scopeSpy).not.toHaveBeenCalled();

    vi.resetModules();
    resetContinuousTutorStreamsForTests();
    resetLiveTutorSessionsForTests();
    resetRecitationRateLimitForTests();
    stubServices(transcripts);
    const staffMods = await setup();
    const runId = staffMods.createRunId();
    staffMods.liveObservation.activateValidationRun(runId);
    const staffSpy = vi.spyOn(staffMods.liveObservation, "createValidationAttemptScope");
    const staff = await drive(staffMods.appRouter.createCaller(context({ runId, requestId: "req_staff" })));
    // The spy does see calls when a run is active, so the ordinary assertion above is meaningful.
    expect(staffSpy).toHaveBeenCalled();

    expect(staff).toEqual(ordinary);
    for (const response of ordinary) {
      expect(response).not.toHaveProperty("validationAttemptId");
      expect(response).not.toHaveProperty("validationCorrelationId");
      expect(response).not.toHaveProperty("stages");
    }
    expect(staffMods.liveObservation.getActiveValidationRun(runId)!.ledger.eventsOfType("live.stage-timing")).toHaveLength(5);
  });

  it("returns the live response before the staff ledger file is rewritten, and the batch catches up", async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(tmpdir(), "live-stage-ledger-"));
    try {
      vi.stubEnv("QURAN_VALIDATION_LEDGER_DIR", dir);
      stubServices(["الحمد"]);
      const { caller, base, runId, liveObservation } = await stagedRun();
      const livePath = path.join(dir, runId, `quran-validation-server-${runId}.json`);
      const typesOnDisk = () => (JSON.parse(readFileSync(livePath, "utf8")).events as Array<{ type: string }>).map((e) => e.type);
      liveObservation.flushPendingValidationLedgers();

      const response = await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 1 }));
      expect(response.acknowledgement.status).toBe("applied");
      // The request's events are in memory but were not written synchronously.
      expect(typesOnDisk()).not.toContain("live.stage-timing");
      expect(liveObservation.pendingValidationLedgerFlushCount()).toBe(1);

      liveObservation.flushPendingValidationLedgers();
      expect(typesOnDisk()).toContain("live.stage-timing");

      // Deactivation writes the full ledger to the final file.
      await caller.recitation.ingestLiveAudio(liveInput({ ...base, sequence: 2, chunkId: "chunk-1" }));
      const entry = liveObservation.deactivateValidationRun(runId)!;
      const finalFile = JSON.parse(readFileSync(path.join(dir, runId, `quran-validation-server-${runId}-final.json`), "utf8"));
      expect(finalFile.ledger.eventCount).toBe(entry.ledger.events.length);
      expect(typesOnDisk()).toHaveLength(entry.ledger.events.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never persists a free-text turnId or chunkId from a real live request", async () => {
    stubServices(["الحمد"]);
    const { caller, base, ledger } = await stagedRun();
    const response = await caller.recitation.ingestLiveAudio(liveInput({
      ...base, sequence: 1, turnId: "Aisha Khan first turn", chunkId: "chunk for aisha@example.com",
    }));
    // The learner response still echoes the IDs exactly as before.
    expect(response.acknowledgement).toMatchObject({ turnId: "Aisha Khan first turn", chunkId: "chunk for aisha@example.com" });
    const events = ledger().events.filter((event) => event.type !== "session.start");
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.details).not.toHaveProperty("turnId");
      expect(event.details).not.toHaveProperty("chunkId");
      expect(event.attemptId).toMatch(/^att_/);
    }
    expect(JSON.stringify(ledger().toJSON())).not.toMatch(/Aisha|aisha@example\.com/);
  });

  it("schedules no ledger writes for ordinary sessions", async () => {
    stubServices(["الحمد"]);
    const { appRouter, liveObservation } = await setup();
    const caller = appRouter.createCaller(context({ requestId: "req_plain_batch" }));
    const started = await start(caller);
    await caller.recitation.ingestLiveAudio(liveInput({
      streamId: started.stream.streamId, session: reference(started.tutor.session), sequence: 1,
    }));
    expect(liveObservation.pendingValidationLedgerFlushCount()).toBe(0);
  });
});
