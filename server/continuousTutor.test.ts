import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveTutorSession } from "@shared/liveTutor";
import {
  commitContinuousTutorInput,
  reserveContinuousTutorInput,
  resetContinuousTutorStreamsForTests,
  startContinuousTutorStream,
} from "./continuousTutor";
import { resetLiveTutorSessionsForTests, tutorSessionCreation } from "./tutorRouter";
import { getTutorStateStore } from "./tutorStateStore";

function tutor() {
  return createLiveTutorSession({
    sessionId: "tutor-live",
    mode: "guided-recitation",
    surah: 1,
    ayah: 2,
    totalAyahs: 7,
    learnerLanguage: "en",
  }).session;
}

async function savedTutor() {
  const session = tutor();
  await getTutorStateStore().swap([tutorSessionCreation(session)]);
  return session;
}

/** Reserve an input that must be accepted, and return the hold on the stream. */
async function claim(input: ReturnType<typeof request>) {
  const reservation = await reserveContinuousTutorInput(input);
  if (reservation.status !== "reserved") throw new Error(`expected a reservation, got ${reservation.status}`);
  return reservation.claim;
}

function request(streamId: string, patch: Partial<Parameters<typeof reserveContinuousTutorInput>[0]> = {}) {
  return {
    streamId,
    tutorSessionId: "tutor-live",
    turnId: "turn-1",
    chunkId: "chunk-1",
    sequence: 1,
    turnComplete: false,
    audioHash: "audio-1",
    ...patch,
  };
}

beforeEach(() => {
  resetContinuousTutorStreamsForTests();
  resetLiveTutorSessionsForTests();
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_URL", "");
  vi.stubEnv("RECITATION_RATE_LIMIT_REDIS_REST_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("continuous Tutor stream ordering", () => {
  it("applies one unique input and acknowledges its sequence", async () => {
    const session = await savedTutor();
    const stream = await startContinuousTutorStream(session);
    const committed = await commitContinuousTutorInput({
      claim: await claim(request(stream.streamId)),
      previousSession: session,
      turnId: "turn-1",
      chunkId: "chunk-1",
      sequence: 1,
      tutorSession: session,
      directive: "keep-listening",
    });
    expect(committed).toMatchObject({
      acknowledgement: { status: "applied", sequence: 1, appliedSequence: 1 },
      snapshot: { lastSequence: 1, tutorRevision: 0, phase: "listening" },
    });
  });

  it("deduplicates a chunk id and repeated partial audio", async () => {
    const session = await savedTutor();
    const stream = await startContinuousTutorStream(session);
    await commitContinuousTutorInput({
      claim: await claim(request(stream.streamId)),
      previousSession: session,
      turnId: "turn-1",
      chunkId: "chunk-1",
      sequence: 1,
      tutorSession: session,
      directive: "keep-listening",
      replay: { nextChannel: "keep-listening", event: null },
    });

    const sameId = await reserveContinuousTutorInput(request(stream.streamId, { sequence: 2, audioHash: "audio-2" }));
    const sameAudio = await reserveContinuousTutorInput(request(stream.streamId, { sequence: 2, chunkId: "chunk-2" }));
    expect(sameId).toMatchObject({
      status: "duplicate",
      replay: { nextChannel: "keep-listening", event: null },
    });
    expect(sameAudio).toMatchObject({
      status: "duplicate",
      replay: { nextChannel: "keep-listening", event: null },
    });
  });

  it("deduplicates a completed turn without treating its earlier preview as the same input", async () => {
    const session = await savedTutor();
    const stream = await startContinuousTutorStream(session);
    await commitContinuousTutorInput({
      claim: await claim(request(stream.streamId)),
      previousSession: session,
      turnId: "turn-1",
      chunkId: "chunk-1",
      sequence: 1,
      tutorSession: session,
      directive: "keep-listening",
    });

    const final = await claim(request(stream.streamId, {
      sequence: 2,
      chunkId: "chunk-final",
      turnComplete: true,
    }));
    await commitContinuousTutorInput({
      claim: final,
      previousSession: session,
      turnId: "turn-1",
      chunkId: "chunk-final",
      sequence: 2,
      tutorSession: session,
      directive: "keep-listening",
    });
    const duplicate = await reserveContinuousTutorInput(request(stream.streamId, {
      sequence: 3,
      chunkId: "chunk-final-retry",
      turnComplete: true,
      audioHash: "another-hash",
    }));
    expect(duplicate.status).toBe("duplicate");
  });

  it("does not replay an obsolete outcome after newer input was committed", async () => {
    const session = await savedTutor();
    const stream = await startContinuousTutorStream(session);
    await commitContinuousTutorInput({
      claim: await claim(request(stream.streamId)),
      previousSession: session,
      turnId: "turn-1",
      chunkId: "chunk-1",
      sequence: 1,
      tutorSession: session,
      directive: "keep-listening",
      replay: { marker: "first" },
    });
    const second = await claim(request(stream.streamId, {
      sequence: 2,
      chunkId: "chunk-2",
      audioHash: "audio-2",
    }));
    await commitContinuousTutorInput({
      claim: second,
      previousSession: session,
      turnId: "turn-1",
      chunkId: "chunk-2",
      sequence: 2,
      tutorSession: session,
      directive: "keep-listening",
      replay: { marker: "second" },
    });

    expect(await reserveContinuousTutorInput(request(stream.streamId, {
      sequence: 3,
      audioHash: "retry-first",
    }))).toMatchObject({ status: "duplicate", replay: null });
  });

  it("rejects skipped and old sequences without rolling state backward", async () => {
    const stream = await startContinuousTutorStream(await savedTutor());
    expect((await reserveContinuousTutorInput(request(stream.streamId, { sequence: 2 }))).status).toBe("out-of-order");
    expect((await reserveContinuousTutorInput(request(stream.streamId))).status).toBe("reserved");
    expect((await reserveContinuousTutorInput(request(stream.streamId, { sequence: 1, chunkId: "late", audioHash: "late" }))).status).toBe("out-of-order");
  });

  it("allows only one in-flight input per stream", async () => {
    const stream = await startContinuousTutorStream(await savedTutor());
    expect((await reserveContinuousTutorInput(request(stream.streamId))).status).toBe("reserved");
    expect((await reserveContinuousTutorInput(request(stream.streamId, {
      sequence: 2,
      chunkId: "chunk-2",
      audioHash: "audio-2",
    }))).status).toBe("out-of-order");
  });

  it("fails closed when the stream is gone", async () => {
    const stream = await startContinuousTutorStream(await savedTutor());
    resetContinuousTutorStreamsForTests();
    expect(await reserveContinuousTutorInput(request(stream.streamId))).toMatchObject({
      status: "lost-stream",
      snapshot: null,
      acknowledgement: { status: "lost-stream", appliedSequence: 0 },
    });
  });
});
