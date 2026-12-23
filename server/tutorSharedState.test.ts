import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { LIVE_CHUNK_INTERVAL_MS } from "@shared/liveRecitation";
import { FAKE_UPSTASH_TOKEN, FAKE_UPSTASH_URL, createFakeUpstash } from "./testing/fakeUpstash";

/**
 * The live lesson on a deployment with more than one server.
 *
 * Each `server()` is a separate copy of the router and everything it imports,
 * as each serverless instance is. The only thing they have in common is the
 * Redis endpoint.
 */
const FATIHA = [
  "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ",
  "ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَـٰلَمِينَ",
  "ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ",
  "مَـٰلِكِ يَوْمِ ٱلدِّينِ",
  "إِيَّاكَ نَعْبُدُ وَإِيَّاكَ نَسْتَعِينُ",
  "ٱهْدِنَا ٱلصِّرَٰطَ ٱلْمُسْتَقِيمَ",
  "صِرَٰطَ ٱلَّذِينَ أَنْعَمْتَ عَلَيْهِمْ غَيْرِ ٱلْمَغْضُوبِ عَلَيْهِمْ وَلَا ٱلضَّآلِّينَ",
];
const SKIPPED_RABB = "الحمد لله العالمين";
const AYAH_2 = "الحمد لله رب العالمين";
/** Not in the Quran text, so finding it in the store can only mean a leak. */
const STRAY_SPEECH = "مرحبا";

const originalFetch = global.fetch;
const redis = createFakeUpstash();
let transcripts: string[] = [];
let transcriptions = 0;
let beforeTranscriptReturns: (() => Promise<unknown>) | null = null;

beforeEach(async () => {
  await redis.reset();
  transcripts = [];
  transcriptions = 0;
  beforeTranscriptReturns = null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  vi.stubEnv("QURAN_EVALUATOR_URL", "");
  vi.stubEnv("QURAN_EVALUATOR_API_KEY", "");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_URL", FAKE_UPSTASH_URL);
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", FAKE_UPSTASH_TOKEN);
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (redis.handles(url)) return redis.fetch(init);
    if (url.includes("api.quran.com/api/v4/verses/by_chapter/1?")) {
      return new Response(JSON.stringify({
        verses: FATIHA.map((text_uthmani, index) => ({
          verse_number: index + 1, verse_key: `1:${index + 1}`, text_uthmani, translations: [],
        })),
        pagination: { next_page: null },
      }));
    }
    if (url.includes("/audio/transcriptions")) {
      transcriptions += 1;
      const text = transcripts.shift() ?? "";
      const hook = beforeTranscriptReturns;
      beforeTranscriptReturns = null;
      await hook?.();
      return new Response(JSON.stringify({ task: "transcribe", language: "ar", duration: 1, text, segments: [] }));
    }
    throw new Error(`Unexpected request to ${url}`);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  // With Redis configured, nothing may ever have been kept in the process.
  const memory = (globalThis as Record<symbol, Map<string, unknown> | undefined>)[Symbol.for("quran-app.tutor-state")];
  expect(memory?.size ?? 0).toBe(0);
  global.fetch = originalFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

function learner(signedIn: boolean): TrpcContext {
  return {
    req: { headers: {}, socket: { remoteAddress: "203.0.113.77" } },
    res: {},
    user: signedIn
      ? {
          id: 771_177, openId: "open-771177", name: "Learner Name", email: "learner@example.test", loginMethod: null,
          role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
        }
      : null,
  } as unknown as TrpcContext;
}

async function server(signedIn = true) {
  vi.resetModules();
  const { appRouter } = await import("./routers");
  return appRouter.createCaller(learner(signedIn));
}
type Server = Awaited<ReturnType<typeof server>>;
type Reference = { sessionId: string; revision: number };

const reference = ({ sessionId, revision }: Reference): Reference => ({ sessionId, revision });
let audioCounter = 0;
const audio = () => Buffer.from(`audio-${audioCounter += 1}`.padEnd(64, "x")).toString("base64");

function openLesson(on: Server, ayah = 2) {
  return on.tutor.start({ mode: "guided-recitation", surah: 1, ayah, totalAyahs: 7, learnerLanguage: "en" });
}

function chunk(streamId: string, session: Reference, sequence: number, patch: Record<string, unknown> = {}) {
  return {
    session: reference(session), streamId, turnId: "turn-1", chunkId: `chunk-${sequence}`, sequence,
    attemptScope: "ayah" as const, stability: "interim" as const, turnComplete: false,
    captureStartedAtMs: 1_000, captureEndedAtMs: 2_000, audioBase64: audio(), mimeType: "audio/webm" as const,
    learningLevel: "qaida" as const, uiLanguage: "en" as const, ...patch,
  };
}

function finished(session: Reference, attemptScope: "ayah" | "word" = "ayah") {
  return {
    session: reference(session),
    attempt: {
      audioBase64: audio(), mimeType: "audio/webm" as const, learningLevel: "qaida" as const,
      uiLanguage: "en" as const, attemptScope,
    },
  };
}

async function openStream(on: Server, session: Reference) {
  const live = await on.recitation.startLive({ session: reference(session) });
  if (!live.stream) throw new Error("expected a stream");
  return live.stream.streamId;
}

/** The lesson as a fresh read of the store describes it. */
async function stored(on: Server, sessionId: string) {
  const answer = await on.tutor.turn({ session: { sessionId, revision: 999_999 }, event: { type: "intent", intent: "hint" } });
  return answer.session;
}

const writes = () => redis.commands.filter(([name]) => name === "EVAL");
const isSwap = (command: string[]) => command[0] === "EVAL";
/** The write that records a processed chunk: lesson, stream and lock together. */
const isCommit = (command: string[]) => command[0] === "EVAL" && command[2] === "3";

/** Do something else at the last moment before the next matching write. */
function beforeNext(matches: (command: string[]) => boolean, action: () => Promise<unknown>) {
  const passthrough = global.fetch;
  let done = false;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!done && redis.handles(String(input)) && matches((JSON.parse(String(init?.body)) as unknown[]).map(String))) {
      done = true;
      await action();
    }
    return passthrough(input, init);
  }) as typeof fetch;
}

describe("one lesson across several servers", () => {
  it("runs from a skipped word to the end of the surah, through a restart", async () => {
    const [a, b] = [await server(), await server()];
    transcripts = ["الحمد لله", SKIPPED_RABB, SKIPPED_RABB, "رب", AYAH_2, ...FATIHA.slice(2)];

    const opened = await openLesson(a);
    const started = await b.tutor.turn({ session: reference(opened.session), event: { type: "intent", intent: "start" } });
    expect(started.status).toBe("updated");
    const streamId = await openStream(a, started.session!);

    // Consecutive chunks land on different servers.
    await b.recitation.ingestLiveAudio(chunk(streamId, started.session!, 1));
    await a.recitation.ingestLiveAudio(chunk(streamId, started.session!, 2));
    const interrupted = await b.recitation.ingestLiveAudio(chunk(streamId, started.session!, 3));
    expect(interrupted).toMatchObject({
      acknowledgement: { status: "applied", appliedSequence: 3 },
      event: { type: "word-omitted", targetWordIndex: 3 },
      tutor: { status: "updated", session: { ayah: 2, phase: "correcting-word" } },
    });

    // Both are gone. A server that has never seen this lesson carries on.
    const c = await server();
    const word = await c.recitation.evaluateWithTutor(finished(interrupted.tutor!.session!, "word"));
    expect(word.tutor).toMatchObject({ status: "updated", session: { ayah: 2, phase: "recite-ayah" } });

    const d = await server();
    let session = word.tutor.session!;
    for (let ayah = 2; ayah <= 7; ayah += 1) {
      const answer = await (ayah % 2 ? c : d).recitation.evaluateWithTutor(finished(session));
      expect(answer.tutor, `ayah ${ayah}`).toMatchObject({ status: "updated", session: { lastCompletedAyah: ayah } });
      session = answer.tutor.session!;
    }
    expect(session.phase).toBe("completed");
  });

  it("keeps preview and production lessons apart in one database", async () => {
    const preview = await server();
    const { session } = await openLesson(preview);
    vi.stubEnv("VERCEL_ENV", "production");
    const seen = await preview.tutor.turn({ session: reference(session), event: { type: "intent", intent: "start" } });
    expect(seen.status).toBe("lost");
    await openLesson(preview);
    const keys = await redis.keys();
    expect(keys.filter((key) => key.startsWith("miqra:tutor:v1:preview:session:"))).toHaveLength(1);
    expect(keys.filter((key) => key.startsWith("miqra:tutor:v1:production:session:"))).toHaveLength(1);
  });
});

describe("two answers for the same moment", () => {
  it("lets one of two simultaneous turns through and calls the other stale", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    const event = { type: "intent" as const, intent: "hint" as const };
    const answers = await Promise.all([a, b].map((on) => on.tutor.turn({ session: reference(session), event })));
    expect(answers.map((answer) => answer.status).sort()).toEqual(["stale", "updated"]);
    expect((await stored(a, session.sessionId))?.revision).toBe(session.revision + 1);
  });

  it("drops a finished ayah whose lesson moved just before it was saved", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    transcripts = [AYAH_2];
    beforeNext(isSwap, () => b.tutor.turn({ session: reference(session), event: { type: "intent", intent: "pause" } }));
    const final = await a.recitation.evaluateWithTutor(finished(session));
    expect(final).toMatchObject({ recitation: null, tutor: { status: "stale", session: { ayah: 2, phase: "paused" } } });
    expect(await stored(b, session.sessionId)).toMatchObject({ ayah: 2, lastCompletedAyah: null, phase: "paused" });
  });

  it("does not let a live correction overwrite a finished ayah", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = [SKIPPED_RABB, SKIPPED_RABB, AYAH_2];
    await a.recitation.ingestLiveAudio(chunk(streamId, session, 1));
    // The final result arrives while the chunk that would interrupt is still
    // being transcribed, and past the point where the lesson was last read.
    let completed: Awaited<ReturnType<Server["recitation"]["evaluateWithTutor"]>> | undefined;
    beforeNext(isCommit, async () => { completed = await b.recitation.evaluateWithTutor(finished(session)); });
    const late = await a.recitation.ingestLiveAudio(chunk(streamId, session, 2));

    expect(completed?.tutor).toMatchObject({ status: "updated", session: { ayah: 3 } });
    expect(late).toMatchObject({
      acknowledgement: { status: "stale", appliedSequence: 1 },
      event: null,
      tutor: { status: "stale", session: { ayah: 3 } },
    });
    expect(await stored(a, session.sessionId)).toMatchObject({ ayah: 3, activeCorrection: null });
    // And the stream is free for the next chunk.
    expect((await redis.keys()).filter((key) => key.includes(":lock:"))).toEqual([]);
  });

  it("does not let a finished recording overwrite a live correction", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = [SKIPPED_RABB, AYAH_2, SKIPPED_RABB];
    await a.recitation.ingestLiveAudio(chunk(streamId, session, 1));
    beforeTranscriptReturns = () => b.recitation.ingestLiveAudio(chunk(streamId, session, 2));
    const final = await a.recitation.evaluateWithTutor(finished(session));
    expect(final).toMatchObject({ recitation: null, tutor: { status: "stale", session: { ayah: 2, phase: "correcting-word" } } });
    expect(await stored(b, session.sessionId)).toMatchObject({ ayah: 2, lastCompletedAyah: null, phase: "correcting-word" });
  });
});

describe("chunks that repeat or arrive out of order", () => {
  it("answers a repeat on another server with the original result, transcribing once", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = [SKIPPED_RABB, SKIPPED_RABB];
    await a.recitation.ingestLiveAudio(chunk(streamId, session, 1));
    const input = chunk(streamId, session, 2);
    const first = await a.recitation.ingestLiveAudio(input);
    const repeat = await b.recitation.ingestLiveAudio(input);
    expect(repeat.acknowledgement).toMatchObject({ status: "duplicate", appliedSequence: 2 });
    expect({ event: repeat.event, tutor: repeat.tutor, nextChannel: repeat.nextChannel })
      .toEqual({ event: first.event, tutor: first.tutor, nextChannel: first.nextChannel });
    expect(transcriptions).toBe(2);
  });

  it("refuses skipped and old sequences, and a second chunk while one is running", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = ["الحمد", "الحمد لله"];
    expect((await b.recitation.ingestLiveAudio(chunk(streamId, session, 2))).acknowledgement.status).toBe("out-of-order");

    let during: Awaited<ReturnType<Server["recitation"]["ingestLiveAudio"]>> | undefined;
    beforeTranscriptReturns = async () => {
      during = await b.recitation.ingestLiveAudio(chunk(streamId, session, 1, { chunkId: "other" }));
    };
    const first = await a.recitation.ingestLiveAudio(chunk(streamId, session, 1));
    expect(during?.acknowledgement.status).toBe("out-of-order");
    expect(first.acknowledgement.status).toBe("applied");
    expect((await b.recitation.ingestLiveAudio(chunk(streamId, session, 1, { chunkId: "late" }))).acknowledgement.status).toBe("out-of-order");
    expect((await b.recitation.ingestLiveAudio(chunk(streamId, session, 2))).acknowledgement.status).toBe("applied");
    expect(transcriptions).toBe(2);
  });

  it("tells the browser nothing about the lock or the audio digest", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    const answer = await a.recitation.ingestLiveAudio(chunk(await openStream(a, session), session, 1));
    expect(Object.keys(answer.acknowledgement).sort()).toEqual(["appliedSequence", "chunkId", "sequence", "status", "turnId"]);
    expect(JSON.stringify(answer)).not.toMatch(/audioHash|lockToken/);
  });
});

describe("expiry", () => {
  it("keeps a lesson for two hours after its last use, then reports it lost", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    await redis.advance(110 * 60);
    expect(await stored(a, session.sessionId)).toMatchObject({ ayah: 2 });
    // Two hours after opening, but not after that last use.
    await redis.advance(110 * 60);
    expect(await stored(a, session.sessionId)).toMatchObject({ ayah: 2 });
    await redis.advance(121 * 60);
    const answer = await a.tutor.turn({ session: reference(session), event: { type: "intent", intent: "start" } });
    expect(answer).toMatchObject({ status: "lost", session: null });
  });

  it("drops an unused stream after 15 minutes and still has the lesson", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = ["الحمد"];
    await redis.advance(14 * 60);
    expect((await a.recitation.ingestLiveAudio(chunk(streamId, session, 1))).acknowledgement.status).toBe("applied");
    await redis.advance(14 * 60);
    expect((await a.recitation.ingestLiveAudio(chunk(streamId, session, 9))).acknowledgement.status).toBe("out-of-order");
    await redis.advance(16 * 60);
    expect((await a.recitation.ingestLiveAudio(chunk(streamId, session, 2))).acknowledgement.status).toBe("lost-stream");
    expect(await stored(a, session.sessionId)).toMatchObject({ ayah: 2 });
    await openStream(a, session);
  });

  it("frees a stream 65 seconds after the request holding it died", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    // The first request takes the lock and is never heard from again.
    beforeTranscriptReturns = () => new Promise(() => {});
    void a.recitation.ingestLiveAudio(chunk(streamId, session, 1));
    await vi.waitFor(() => expect(transcriptions).toBe(1));
    transcripts = ["الحمد"];
    const next = () => b.recitation.ingestLiveAudio(chunk(streamId, session, 1, { chunkId: "next" }));

    await redis.advance(60);
    expect((await next()).acknowledgement.status).toBe("out-of-order");
    await redis.advance(6);
    expect((await next()).acknowledgement.status).toBe("applied");
  });

  it("writes nothing for a request that outlived its lock", async () => {
    const [a, b] = [await server(), await server()];
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = ["الحمد", "الحمد لله"];
    beforeTranscriptReturns = async () => {
      await redis.advance(66);
      await b.recitation.ingestLiveAudio(chunk(streamId, session, 1, { chunkId: "taken-over" }));
    };
    await expect(a.recitation.ingestLiveAudio(chunk(streamId, session, 1))).rejects.toMatchObject({ code: "CONFLICT" });
    const after = await b.recitation.ingestLiveAudio(chunk(streamId, session, 5));
    expect(after.stream).toMatchObject({ lastSequence: 1, tracker: { expectedWordIndex: 3 } });
  });
});

describe("when Redis does not answer", () => {
  it("refuses a review the limiter cannot count, as unavailable rather than as too many", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    redis.failWhen = ([name]) => name === "INCR";
    await expect(a.recitation.evaluateWithTutor(finished(session))).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(transcriptions).toBe(0);
  });

  const unavailable = { code: "SERVICE_UNAVAILABLE" };

  it("says temporarily unavailable on every route, and the place is there afterwards", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    redis.down = true;
    const event = { type: "intent" as const, intent: "start" as const };
    await expect(openLesson(a)).rejects.toMatchObject(unavailable);
    await expect(a.tutor.turn({ session: reference(session), event })).rejects.toMatchObject(unavailable);
    await expect(a.recitation.startLive({ session: reference(session) })).rejects.toMatchObject(unavailable);
    await expect(a.recitation.ingestLiveAudio(chunk(streamId, session, 1))).rejects.toMatchObject(unavailable);
    await expect(a.recitation.evaluateWithTutor(finished(session))).rejects.toMatchObject(unavailable);
    expect(transcriptions).toBe(0);

    redis.down = false;
    expect(await stored(a, session.sessionId)).toEqual(session);
    transcripts = ["الحمد"];
    expect((await a.recitation.ingestLiveAudio(chunk(streamId, session, 1))).acknowledgement.status).toBe("applied");
  });

  it("does not advance when the result of a correct ayah cannot be saved", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    transcripts = [AYAH_2, AYAH_2];
    redis.failWhen = isSwap;
    await expect(a.recitation.evaluateWithTutor(finished(session))).rejects.toMatchObject(unavailable);
    redis.failWhen = null;
    expect(await stored(a, session.sessionId)).toEqual(session);
    expect((await a.recitation.evaluateWithTutor(finished(session))).tutor.session).toMatchObject({ ayah: 3 });
  });

  it("replays an interruption that was saved but whose answer was lost", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = [SKIPPED_RABB, SKIPPED_RABB];
    await a.recitation.ingestLiveAudio(chunk(streamId, session, 1));
    const input = chunk(streamId, session, 2);
    redis.loseAnswerWhen = isCommit;
    await expect(a.recitation.ingestLiveAudio(input)).rejects.toMatchObject(unavailable);
    expect(await a.recitation.ingestLiveAudio(input)).toMatchObject({
      acknowledgement: { status: "duplicate" },
      event: { targetWordIndex: 3 },
      tutor: { session: { phase: "correcting-word" } },
    });
    expect(transcriptions).toBe(2);
  });

  it("treats half a configuration, and a refused token, as unavailable", async () => {
    const a = await server();
    vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", "wrong");
    await expect(openLesson(a)).rejects.toMatchObject(unavailable);
    vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", "");
    await expect(openLesson(a)).rejects.toMatchObject(unavailable);
  });

  it("logs the kind of failure and no key, address or token", async () => {
    const a = await server();
    redis.down = true;
    await expect(openLesson(a)).rejects.toMatchObject(unavailable);
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ["[tutor] shared lesson store unavailable", { reason: "unreachable" }],
    ]);
  });
});

describe("what is stored", () => {
  it("holds no audio, transcript, heard word or identity", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    transcripts = [`الحمد ${STRAY_SPEECH}`, `${AYAH_2} ${STRAY_SPEECH}`, `الرحمن ${STRAY_SPEECH}`];
    const interim = chunk(streamId, session, 1);
    await a.recitation.ingestLiveAudio(interim);
    const complete = chunk(streamId, session, 2, { turnComplete: true, stability: "final", turnId: "turn-2" });
    const answer = await a.recitation.ingestLiveAudio(complete);
    // The learner's own answer still has it. Only the stored copy does not.
    expect(answer.recitation?.transcript).toContain(STRAY_SPEECH);
    const recorded = finished(answer.tutor!.session!);
    await a.recitation.evaluateWithTutor(recorded);

    const repeat = await a.recitation.ingestLiveAudio({ ...complete, sequence: 3, chunkId: "again" });
    expect(repeat).toMatchObject({
      acknowledgement: { status: "duplicate" },
      recitation: { transcript: "", score: answer.recitation!.score, verseFollowing: answer.recitation!.verseFollowing },
    });
    expect(repeat.recitation!.expectedWords.length).toBeGreaterThan(0);
    for (const word of [...repeat.recitation!.expectedWords, ...repeat.recitation!.extraWords, ...repeat.recitation!.corrections]) {
      expect(word.heard).toBeNull();
    }

    const everythingWritten = JSON.stringify(writes());
    expect(everythingWritten).toContain("verseFollowing");
    for (const secret of [
      STRAY_SPEECH, "الحمد", interim.audioBase64, complete.audioBase64, recorded.attempt.audioBase64,
      "771177", "Learner Name", "learner@example.test", "203.0.113.77",
    ]) expect(everythingWritten, secret).not.toContain(secret);
  });

  it("gives every key an expiry", async () => {
    const a = await server();
    const { session } = await openLesson(a);
    const streamId = await openStream(a, session);
    let whileRunning: number[] = [];
    beforeTranscriptReturns = async () => {
      whileRunning = await Promise.all((await redis.keys()).filter((key) => key.includes(":lock:")).map(redis.ttl));
    };
    await a.recitation.ingestLiveAudio(chunk(streamId, session, 1));
    expect(whileRunning).toEqual([65]);
    const ttl = async (kind: string) => redis.ttl((await redis.keys()).find((key) => key.includes(`:${kind}:`))!);
    expect(await ttl("session")).toBe(2 * 60 * 60);
    expect(await ttl("stream")).toBe(15 * 60);
  });
});

describe("pacing", () => {
  it.each([
    ["a guest", false, LIVE_CHUNK_INTERVAL_MS.guest, 16],
    ["a signed-in learner", true, LIVE_CHUNK_INTERVAL_MS.signedIn, 32],
  ])("keeps %s under the live limit for a minute, and resumes after hitting it", async (_who, signedIn, interval, limit) => {
    const a = await server(signedIn);
    const { session } = await openLesson(a);
    const live = await a.recitation.startLive({ session: reference(session) });
    expect(live.chunkIntervalMs).toBe(interval);
    const streamId = live.stream!.streamId;

    let sequence = 0;
    for (let at = interval; at <= 60_000; at += interval) {
      sequence += 1;
      const answer = await a.recitation.ingestLiveAudio(chunk(streamId, session, sequence));
      expect(answer.acknowledgement.status).toBe("applied");
    }
    expect(sequence).toBeLessThanOrEqual(limit);

    // Past the limit, all at once: refused with a time to come back.
    while (sequence < limit) {
      sequence += 1;
      await a.recitation.ingestLiveAudio(chunk(streamId, session, sequence));
    }
    const refused = chunk(streamId, session, sequence + 1);
    const error = await a.recitation.ingestLiveAudio(refused).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "TOO_MANY_REQUESTS", cause: { retryAfterSeconds: expect.any(Number) } });
    const { retryAfterSeconds } = (error as { cause: { retryAfterSeconds: number } }).cause;
    expect(retryAfterSeconds).toBeGreaterThan(0);
    expect(retryAfterSeconds).toBeLessThanOrEqual(60);

    // The same lesson, stream and sequence carry on after the reset.
    await redis.advance(retryAfterSeconds);
    expect((await a.recitation.ingestLiveAudio(refused)).acknowledgement).toMatchObject({
      status: "applied", appliedSequence: sequence + 1,
    });
  });
});

describe("without Redis", () => {
  it("keeps the lesson in process memory, with the same lifetime", async () => {
    vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_URL", "");
    vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", "");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const a = await server();
      const { session } = await openLesson(a);
      const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
      later(110);
      expect(await stored(a, session.sessionId)).toMatchObject({ ayah: 2 });
      later(110);
      expect(await stored(a, session.sessionId)).toMatchObject({ ayah: 2 });
      later(121);
      expect(await stored(a, session.sessionId)).toBeNull();
      expect(redis.commands).toEqual([]);
    } finally {
      vi.useRealTimers();
      (await import("./tutorStateStore")).resetTutorMemoryForTests("session", "stream", "lock");
    }
  });
});

describe("the wait a browser is told about", () => {
  it("crosses the network as retryAfterSeconds", async () => {
    vi.resetModules();
    const { RateLimitedCause, publicProcedure, router } = await import("./_core/trpc");
    const { TRPCError } = await import("@trpc/server");
    const { fetchRequestHandler } = await import("@trpc/server/adapters/fetch");
    const limited = router({
      busy: publicProcedure.query(() => {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", cause: new RateLimitedCause(17) });
      }),
    });
    const response = await fetchRequestHandler({
      endpoint: "/trpc", router: limited, req: new Request("http://localhost/trpc/busy"), createContext: () => learner(false),
    });
    expect(await response.json()).toMatchObject({ error: { json: { data: { code: "TOO_MANY_REQUESTS", retryAfterSeconds: 17 } } } });
  });
});
